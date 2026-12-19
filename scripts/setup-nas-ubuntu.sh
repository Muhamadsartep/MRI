#!/usr/bin/env bash
# Run on the Ubuntu backend host with the same account used by install-linux-service.sh.
set +x +v
set -euo pipefail
umask 077
export LC_ALL=C
unset BASH_ENV ENV

die() { printf 'NAS setup: %s\n' "$*" >&2; exit 1; }

if [[ $# -lt 1 || $# -gt 2 ]]; then
  printf 'Usage: sudo bash %s SERVICE_USER [//HOST/SHARE]\n' "$0" >&2
  exit 2
fi
[[ $EUID -eq 0 ]] || die 'Run as root (sudo).'
service_user=$1
[[ $service_user =~ ^[a-z_][a-z0-9_-]*$ ]] &&
  uid=$(id -u -- "$service_user") && [[ $uid != 0 ]] &&
  gid=$(id -g -- "$service_user") ||
  die 'Specify the existing, unprivileged backend service account.'
share=${2-//10.0.0.50/ris-backup}
share_pattern='^//[a-zA-Z0-9][a-zA-Z0-9._-]*/[a-zA-Z0-9_][a-zA-Z0-9._$-]*$'
[[ $share =~ $share_pattern ]] ||
  die 'Specify a share as //HOST/SHARE without a subdirectory, spaces or mount options.'

mountpoint=/mnt/nas-backup
creds=/etc/nas-creds
fstab=/etc/fstab
lockdir=/run/ris-nas-setup
marker='# RIS NAS backup: managed by setup-nas-ubuntu.sh'
options="credentials=$creds,vers=3.0,_netdev,nofail,x-systemd.automount,x-systemd.mount-timeout=20s,uid=$uid,gid=$gid,forceuid,forcegid,file_mode=0600,dir_mode=0700,nosuid,nodev,noexec"
entry="$share $mountpoint cifs $options 0 0"
mount_unit=$(systemd-escape --path --suffix=mount "$mountpoint")
automount_unit=$(systemd-escape --path --suffix=automount "$mountpoint")

trusted_dir() {
  local mode
  [[ ! -L $1 && -d $1 ]] || die "Expected a real directory at $1."
  mode=$(stat -c '%u:%a' -- "$1")
  [[ $mode == 0:* ]] && (( (8#${mode#*:} & 022) == 0 )) ||
    die "$1 must be owned by root and not writable by group or others."
}

trusted_file() {
  local mode
  [[ ! -L $1 && -f $1 ]] || die "Expected a regular, non-symlink file at $1."
  mode=$(stat -c '%u:%h:%a' -- "$1")
  [[ $mode == 0:1:* ]] && (( (8#${mode##*:} & 022) == 0 )) ||
    die "$1 must be owned by root, have one link, and not be writable by group or others."
}

for parent in /etc /mnt /run; do trusted_dir "$parent"; done
[[ /proc/self/ns/mnt -ef /proc/1/ns/mnt ]] ||
  die 'Run in the host systemd mount namespace.'
if [[ ! -e $lockdir && ! -L $lockdir ]]; then
  mkdir -m 0700 -- "$lockdir" || [[ -d $lockdir ]] || die 'Could not create the setup lock directory.'
fi
trusted_dir "$lockdir"
exec 9< "$lockdir"
flock -n 9 || die 'Another NAS setup is running.'
trusted_file "$fstab"
fstab_version=$(stat -c '%d:%i:%s:%y:%z' -- "$fstab")

# Accept only our exact marked entry for this mount point. Do not adopt or rewrite
# existing mounts, records, or stale records for a different account/share.
managed=0
expect_entry=0
while IFS= read -r line || [[ -n $line ]]; do
  if (( expect_entry )); then
    [[ $line == "$entry" ]] || die "Conflicting or incomplete managed entry in $fstab."
    expect_entry=0
    managed=1
  elif [[ $line == "$marker" ]]; then
    (( ! managed )) || die "Duplicate managed entry in $fstab."
    expect_entry=1
  else
    read -r spec target _ <<< "$line"
    [[ -n $spec && $spec != \#* && ${target:-} == /* ]] || continue
    # fstab uses octal escapes in fields (including \040 and \011).
    printf -v target '%b' "${target//\\/\\0}"
    target=$(realpath -ms -- "$target")
    [[ $target != "$mountpoint" && $target != "$mountpoint/"* ]] ||
      die "Conflicting mount point in $fstab: $target."
    target=$(realpath -m -- "$target")
    [[ $target != "$mountpoint" && $target != "$mountpoint/"* ]] ||
      die "Conflicting mount alias in $fstab: $target."
  fi
done < "$fstab"
(( ! expect_entry )) || die "Missing managed mount entry in $fstab."

# Query the kernel table without stat'ing the mount point (which could wake autofs).
inspect_mounts() {
  local table target source type root flags fs_flags id parent autofs_id= cifs_parent=
  cifs_active=0
  automount_active=0
  table=$(findmnt --kernel --list --raw --noheadings --nocanonicalize \
    -o TARGET,SOURCE,FSTYPE,FSROOT,VFS-OPTIONS,FS-OPTIONS,ID,PARENT) ||
    die 'Could not read the kernel mount table.'
  while read -r target source type root flags fs_flags id parent; do
    [[ $target == "$mountpoint" ]] || continue
    (( managed )) || die "$mountpoint already has a mount; unmount it before first-time setup."
    case $type in
      autofs)
        [[ $source == systemd-1 && $root == / && $automount_active == 0 ]] ||
          die "Unexpected automount at $mountpoint."
        automount_active=1
        autofs_id=$id
        ;;
      cifs)
        [[ $source == "$share" && $root == / && ,$flags, == *,rw,* &&
           ,$fs_flags, == *,vers=3.0,* && $cifs_active == 0 ]] ||
          die "Unexpected CIFS mount at $mountpoint; expected the writable SMB 3.0 root of $share."
        cifs_active=1
        cifs_parent=$parent
        ;;
      *) die "Unexpected filesystem ($type) at $mountpoint." ;;
    esac
  done <<< "$table"
  if (( cifs_active && automount_active )); then
    [[ -n $autofs_id && $cifs_parent == "$autofs_id" ]] ||
      die "The CIFS mount is not on top of the automount at $mountpoint."
  fi
}

check_unit() {
  local unit=$1 required=$2 properties key value load= fragment= source= what= where= type= unit_options= option
  properties=$(systemctl show -p LoadState -p FragmentPath -p SourcePath \
    -p What -p Where -p Type -p Options -- "$unit") ||
    [[ $properties == *'LoadState=not-found'* ]] || die 'Could not query the host systemd manager.'
  while IFS='=' read -r key value; do
    case $key in
      LoadState) load=$value ;;
      FragmentPath) fragment=$value ;;
      SourcePath) source=$value ;;
      What) what=$value ;;
      Where) where=$value ;;
      Type) type=$value ;;
      Options) unit_options=$value ;;
    esac
  done <<< "$properties"
  if [[ $load == not-found && $required == 0 ]]; then return 0; fi
  [[ $load == loaded && $source == "$fstab" && $fragment == "/run/systemd/generator/$unit" ]] ||
    die "Expected $unit to be generated by $fstab; inspect conflicting or missing systemd configuration."
  [[ $where == "$mountpoint" ]] || die "Unexpected mount point in $unit."
  if [[ $unit == "$mount_unit" ]]; then
    [[ $what == "$share" && $type == cifs ]] || die "Unexpected share or filesystem in $unit."
    # The generator may consume fstab-only options. Once mounted, systemd
    # reports kernel options instead of the configured options.
    if (( ! cifs_active )); then
      for option in "credentials=$creds" vers=3.0 "uid=$uid" "gid=$gid" \
        forceuid forcegid file_mode=0600 dir_mode=0700 nosuid nodev noexec; do
        [[ ,$unit_options, == *,"$option",* ]] || die "Missing required mount option $option in $unit."
      done
    fi
  fi
}

check_credentials() {
  trusted_file "$creds"
  [[ $(stat -c '%u:%g:%a' -- "$creds") == 0:0:600 && -s $creds ]] ||
    die "$creds must be nonempty and owned by root:root with mode 0600."
}

inspect_mounts
check_unit "$mount_unit" 0
check_unit "$automount_unit" "$automount_active"
if [[ -e $creds || -L $creds ]]; then
  check_credentials
elif (( cifs_active || automount_active )); then
  die "$creds is missing for the active managed configuration."
fi

if (( ! cifs_active && ! automount_active )); then
  [[ -e $mountpoint || -L $mountpoint ]] || mkdir -m 0755 -- "$mountpoint"
  trusted_dir "$mountpoint"
  (
    # Pin this directory so path-based operations below cannot follow a later overmount.
    cd -- "$mountpoint"
    inspect_mounts
    (( ! cifs_active && ! automount_active )) || die "$mountpoint became mounted during setup; retry."
    contents=$(find . -mindepth 1 -maxdepth 1 -printf x -quit)
    [[ -z $contents ]] || die "$mountpoint is not mounted and contains local data; nothing was removed."
    attrs=$(lsattr -d -- .) || die "Cannot read attributes on the local $mountpoint directory."
    if [[ ${attrs%% *} != *i* ]]; then
      chattr +i . || die "Cannot make the local $mountpoint directory immutable."
      attrs=$(lsattr -d -- .)
    fi
    [[ ${attrs%% *} == *i* ]] || die "Failed to verify immutability on the local $mountpoint directory."
  )
else
  printf '%s is already managed and mounted or automounted; leaving its underlying directory untouched.\n' "$mountpoint"
fi

installed() { [[ $(dpkg-query -W -f='${db:Status-Status}' -- "$1" 2>/dev/null) == installed ]]; }
if ! installed cifs-utils || ! installed rsync; then
  apt-get update
  apt-get install -y -- cifs-utils rsync
fi

creds_tmp=
fstab_tmp=
cleanup() {
  if [[ -n $creds_tmp ]]; then rm -f -- "$creds_tmp"; fi
  if [[ -n $fstab_tmp ]]; then rm -f -- "$fstab_tmp"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

create_credentials() {
  local nas_username nas_password tty
  export -n nas_username nas_password
  exec {tty}<> /dev/tty || die "A terminal is required to create $creds."
  printf 'NAS username: ' >&"$tty"
  IFS= read -r -u "$tty" nas_username || die 'Could not read the NAS username.'
  printf 'NAS password: ' >&"$tty"
  if ! IFS= read -rs -u "$tty" nas_password; then
    printf '\n' >&"$tty"
    die 'Could not read the NAS password.'
  fi
  printf '\n' >&"$tty"
  exec {tty}>&-
  [[ -n $nas_username && -n $nas_password &&
     $nas_username != *$'\r'* && $nas_password != *$'\r'* ]] ||
    die 'Credentials must be nonempty single-line values.'
  creds_tmp=$(mktemp /etc/.nas-creds.XXXXXXXXXX)
  printf 'username=%s\npassword=%s\n' "$nas_username" "$nas_password" > "$creds_tmp"
  unset nas_username nas_password
  chown 0:0 -- "$creds_tmp"
  mv -nT -- "$creds_tmp" "$creds"
  [[ ! -e $creds_tmp ]] || die "$creds appeared during setup; refusing to overwrite it."
  creds_tmp=
}

if [[ ! -e $creds && ! -L $creds ]]; then create_credentials; fi
check_credentials

if (( ! managed )); then
  fstab_tmp=$(mktemp /etc/.ris-fstab.XXXXXXXXXX)
  cp --preserve=all -- "$fstab" "$fstab_tmp"
  printf '\n%s\n%s\n' "$marker" "$entry" >> "$fstab_tmp"
  trusted_file "$fstab"
  [[ $(stat -c '%d:%i:%s:%y:%z' -- "$fstab") == "$fstab_version" ]] ||
    die "$fstab changed during setup; retry."
  inspect_mounts
  mv -T -- "$fstab_tmp" "$fstab"
  fstab_tmp=
  managed=1
fi

systemctl daemon-reload
inspect_mounts
check_unit "$mount_unit" 1
check_unit "$automount_unit" 1
if (( ! cifs_active )); then
  systemctl start "$automount_unit"
  systemctl start "$mount_unit" || die "Could not mount $share; check NAS access and retry."
fi
inspect_mounts
(( cifs_active )) || die "$share is not mounted as writable CIFS at $mountpoint."

# The only write on the share is a uniquely named probe, created and removed as
# the service user. Working inside the mount pins it for the life of the probe.
if ! runuser -u "$service_user" -- sh -s -- "$mountpoint" <<'PROBE'
set -euC
umask 077
cd -- "$1"
probe=$(mktemp -d -- .ris-nas-write-test.XXXXXXXXXX)
trap 'rm -f -- "$probe/payload"; rmdir -- "$probe"' EXIT
trap 'exit 1' HUP INT TERM
printf 'RIS NAS write test\n' > "$probe/payload"
rm -- "$probe/payload"
rmdir -- "$probe"
trap - EXIT
PROBE
then
  die "Write/cleanup test failed for $service_user on $mountpoint."
fi
inspect_mounts
(( cifs_active )) || die 'The CIFS mount disappeared during verification.'
printf 'Verified %s at %s (CIFS), writable by %s. Systemd automount is configured for boot.\n' \
  "$share" "$mountpoint" "$service_user"
printf 'For the backend, set NAS_BACKUP_DIR=%s in its configuration separately.\n' "$mountpoint"
