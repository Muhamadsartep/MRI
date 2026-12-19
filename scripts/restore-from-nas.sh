#!/usr/bin/env bash
# Clean-host recovery for the Ubuntu/systemd deployment of RIS and Orthanc.
set -euo pipefail
export LC_ALL=C
umask 077

usage() {
  cat <<'EOF'
Usage: sudo bash scripts/restore-from-nas.sh [--dry-run] [options]

Restore the current completed backup on the SMB mount /mnt/nas-backup.
Mount it using Ubuntu's normal CIFS credentials first; the script never prompts
for NAS credentials. If the completion marker is missing, a fresh completed
backup from the marker-writing backup service is required.

  --dry-run              Check the mount, marker, archives and paths only.
                         No copies, service commands, DB connections or prompts.
  --data-dir PATH        Absolute backend DATA_DIR (default: backend/data).
                         A non-default path must be outside the project.
  --pg-host HOST         PostgreSQL TCP host (default: 127.0.0.1).
  --pg-port PORT         PostgreSQL TCP port (default: 5432).
  --pg-user ROLE         Login/owner of both target databases (default: ris).
  --ris-db NAME          RIS database name in backup and on host (default: ris).
  --orthanc-db NAME      Index database name in backup and on host
                         (default: orthanc_index).
  --orthanc-owner UID:GID
                         Host-side numeric owner Orthanc writes as (required
                         for a real restore; account for container ID mapping).
  -h, --help             Show this help.

Use the matching software/configuration and pre-create both empty databases
owned by --pg-user. Check these settings against both deployment .env files;
this script does not read them for restore settings. Use libpq's password
prompt or a .pgpass/PGPASSFILE readable by the invoking user (root with sudo).
Have no other writers or service supervisors targeting this deployment.
Local destination parents must already exist and have room for a full staged
copy. Existing trees are renamed aside; the script never drops databases.
EOF
}

say() { printf '%s\n' "$*"; }
warn() { printf '%s\n' "$*" >&2; }
die() { warn "ERROR: $*"; exit 1; }

dry_run=0
nas=/mnt/nas-backup
data_dir=
pg_host=127.0.0.1
pg_port=5432
pg_user=ris
ris_db=ris
orthanc_db=orthanc_index
orthanc_owner=
unit=ris-backend.service

while (( $# )); do
  case $1 in
    -h|--help) usage; exit 0 ;;
    --dry-run) dry_run=1; shift ;;
    --data-dir|--pg-host|--pg-port|--pg-user|--ris-db|--orthanc-db|--orthanc-owner)
      [[ $# -ge 2 && -n $2 && $2 != --* ]] || die "$1 requires a value (see --help)."
      case $1 in
        --data-dir) data_dir=$2 ;;
        --pg-host) pg_host=$2 ;;
        --pg-port) pg_port=$2 ;;
        --pg-user) pg_user=$2 ;;
        --ris-db) ris_db=$2 ;;
        --orthanc-db) orthanc_db=$2 ;;
        --orthanc-owner) orthanc_owner=$2 ;;
      esac
      shift 2 ;;
    *) die "Unknown option: $1 (see --help)." ;;
  esac
done

[[ $(uname -s) == Linux ]] || die "Run this script on the Ubuntu recovery host."
for tool in realpath findmnt stat date pg_restore awk; do
  command -v "$tool" >/dev/null || die "Required command not found: $tool."
done
if (( ! dry_run )); then
  [[ $EUID -eq 0 ]] || die "Run the restore with sudo."
  [[ -t 0 ]] || die "A real restore requires an interactive terminal."
  [[ -n $orthanc_owner ]] || die "Supply the Orthanc storage owner with --orthanc-owner UID:GID."
  for tool in systemctl docker psql rsync find cp flock mktemp mkdir rm rmdir mv chown runuser id getent; do
    command -v "$tool" >/dev/null || die "Required command not found: $tool."
  done
fi

name_pattern='^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}$'
for name in "$pg_user" "$ris_db" "$orthanc_db"; do
  [[ $name =~ $name_pattern ]] || die "Invalid PostgreSQL role or database name: $name."
done
[[ $ris_db != "$orthanc_db" ]] || die "RIS and Orthanc must use different databases."
[[ $pg_host =~ ^[A-Za-z0-9_:][A-Za-z0-9_.:%-]*$ ]] || die "Use one explicit PostgreSQL TCP host."
[[ $pg_port =~ ^[1-9][0-9]{0,4}$ ]] && (( pg_port <= 65535 )) || die "Invalid PostgreSQL port."
if [[ -n $orthanc_owner ]]; then
  [[ $orthanc_owner =~ ^(0|[1-9][0-9]{0,9}):(0|[1-9][0-9]{0,9})$ ]] ||
    die "--orthanc-owner must be a numeric UID:GID."
  (( ${orthanc_owner%:*} < 4294967295 && ${orthanc_owner#*:} < 4294967295 )) ||
    die "--orthanc-owner UID and GID must fit Linux's numeric ID range."
fi

script=$(realpath -e -- "${BASH_SOURCE[0]}")
project=$(realpath -e -- "${script%/*}/..")
orthanc_dir=$project/orthanc-db
default_data=$project/backend/data
data_dir=${data_dir:-$default_data}
[[ $data_dir == /* && $data_dir != *[[:cntrl:]]* ]] || die "Use an absolute, printable --data-dir path."
data_dir=$(realpath -ms -- "$data_dir")
[[ -f $project/docker-compose.yml && -d $project/backend ]] || die "Not a RIS project: $project."
[[ $data_dir != / ]] || die "--data-dir cannot be the filesystem root."

overlap() {
  [[ $1 == "$2" || $1 == "$2/"* || $2 == "$1/"* ]]
}

mount_id() {
  local info id type extra
  # With systemd automount, both the autofs stub and CIFS can occupy the same path.
  info=$(findmnt --kernel --raw --noheadings --nocanonicalize --types cifs,smb3 --output ID,FSTYPE --mountpoint "$nas") || return 1
  [[ $info != *$'\n'* ]] || return 1
  read -r id type extra <<< "$info"
  [[ $id =~ ^[0-9]+$ && ( $type == cifs || $type == smb3 ) && -z $extra ]] || return 1
  printf '%s\n' "$id"
}

check_local_path() {
  local dest=$1 parent filesystem
  parent=${dest%/*}
  [[ -n $parent && -d $parent ]] || die "Destination parent must exist: $parent."
  [[ $(realpath -m -- "$dest") == "$dest" && ! -L $dest ]] ||
    die "Destination or its parent crosses a symlink: $dest."
  [[ ! -e $dest || -d $dest ]] || die "Destination is not a directory: $dest."
  if findmnt --kernel --noheadings --mountpoint "$dest" >/dev/null 2>&1; then
    die "A destination cannot itself be a mount point: $dest."
  fi
  filesystem=$(findmnt --kernel --noheadings --output FSTYPE --target "$parent") ||
    die "Cannot determine the filesystem for $parent."
  case $filesystem in
    cifs|smb3|smbfs|nfs*|9p|fuse.*) die "Use local destination storage: $dest." ;;
  esac
}

[[ ! -L $nas && $(realpath -m -- "$nas") == "$nas" ]] || die "Use the actual NAS mount point: $nas."
if overlap "$project" "$nas" || overlap "$data_dir" "$nas" || overlap "$data_dir" "$orthanc_dir"; then
  die "The NAS, project and restore destinations must not overlap."
fi
if [[ $data_dir != "$default_data" ]] && overlap "$data_dir" "$project"; then
  die "A non-default DATA_DIR must be outside the project."
fi
check_local_path "$orthanc_dir"
check_local_path "$data_dir"
if [[ $orthanc_dir -ef $data_dir ]] ||
   [[ ${orthanc_dir##*/} == "${data_dir##*/}" && ${orthanc_dir%/*} -ef ${data_dir%/*} ]]; then
  die "The two restore destinations refer to the same directory."
fi

# Pin the verified CIFS mount. Even a lazy unmount cannot make these reads fall
# through to a same-named local directory under /mnt. Confirm the fd's mount ID.
nas_id=$(mount_id) || die "$nas must be a mounted CIFS/SMB share (findmnt did not confirm it)."
exec {nas_fd}< "$nas" || die "Cannot open the mounted NAS directory: $nas."
source_root=/proc/$$/fd/$nas_fd
fd_id=
while read -r key value _; do
  if [[ $key == mnt_id: ]]; then fd_id=$value; break; fi
done < "/proc/$$/fdinfo/$nas_fd"
[[ $fd_id == "$nas_id" && -d $source_root ]] || die "NAS mount changed while opening it."
marker=$source_root/.ris-recovery-ready
marker_missing="No current completion marker at $nas/.ris-recovery-ready. Run a fresh backup to successful completion with the marker-writing backup service."

read_marker() {
  [[ -f $marker && ! -L $marker ]] || die "$marker_missing"
  # With a NUL delimiter, successful read means a NUL or 512-byte limit was
  # hit. On ordinary EOF Bash preserves the final LF in the captured bytes.
  marker_text=
  if IFS= read -r -d '' -n 512 marker_text < "$marker"; then
    die "Invalid NAS completion marker (too long or contains NUL)."
  fi
}

marker_identity() { stat -L --printf='%d:%i:%s:%y:%z' -- "$marker"; }
[[ -f $marker && ! -L $marker ]] || die "$marker_missing"
marker_id=$(marker_identity) || die "$marker_missing"
read_marker
stamp=${marker_text%%$'\n'*}
stamp_pattern='^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}([0-9]{2}_[0-9]{3})?$'
[[ $stamp =~ $stamp_pattern ]] || die "Invalid timestamp in the NAS completion marker."
clock=${stamp:11:4}
seconds=${stamp:15:2}
date -u -d "${stamp:0:10} ${clock:0:2}:${clock:2:2}:${seconds:-00}" >/dev/null 2>&1 ||
  die "Invalid date/time in the NAS completion marker."
ris_dump=${ris_db}_${stamp}.dump
orthanc_dump=${orthanc_db}_${stamp}.dump
expected_marker=$stamp$'\n'$ris_dump$'\n'$orthanc_dump$'\n'
[[ $marker_text == "$expected_marker" ]] ||
  die "The completion marker must name the exact RIS and Orthanc dumps for $stamp, in that order, with LF line endings."

check_marker() {
  [[ $(mount_id) == "$nas_id" ]] || die "NAS mount changed; no further changes will be made."
  read_marker
  [[ $marker_text == "$expected_marker" && $(marker_identity) == "$marker_id" ]] ||
    die "The NAS completion marker changed. Retry after the backup finishes."
}

check_archive() {
  local archive=$1 database=$2
  [[ -f $archive && ! -L $archive && -s $archive ]] || die "Missing or invalid archive: ${archive##*/}."
  if ! pg_restore --list "$archive" | awk -v db="$database" '
      $1 == ";" && $2 == "dbname:" && NF == 3 && $3 == db { matched = 1 }
      END { exit !matched }
    '; then
    die "Cannot list ${archive##*/} as a PostgreSQL archive for $database. Check the backup and pg_restore version."
  fi
}

for tree in db orthanc-db data; do
  [[ -d $source_root/$tree && ! -L $source_root/$tree ]] || die "Missing or invalid NAS directory: $nas/$tree."
  [[ $(findmnt --kernel --raw --noheadings --output ID --target "$nas/$tree") == "$nas_id" ]] ||
    die "NAS directory is not on the verified SMB mount: $nas/$tree."
done
check_archive "$source_root/db/$ris_dump" "$ris_db"
check_archive "$source_root/db/$orthanc_dump" "$orthanc_db"
check_marker

say "Completed backup: $stamp ($nas)"
say "  $ris_dump -> $pg_host:$pg_port/$ris_db (role $pg_user)"
say "  $orthanc_dump -> $pg_host:$pg_port/$orthanc_db (role $pg_user)"
say "  orthanc-db/ -> $orthanc_dir (UID:GID ${orthanc_owner:-not specified})"
say "  data/ -> $data_dir (owned by the backend service account)"
if (( dry_run )); then
  say "Dry run: mount, marker, archive lists and destination paths checked. No files copied, database connections made or services changed."
  exit 0
fi

unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD DOCKER_CONTEXT
export PGCONNECT_TIMEOUT=15
pg=(--host "$pg_host" --port "$pg_port" --username "$pg_user")
docker_local=(docker --host unix:///var/run/docker.sock)
compose=("${docker_local[@]}" compose --project-name ris --project-directory "$project"
         --file "$project/docker-compose.yml" --env-file "$project/.env")
exec {lock_fd}< "$project/docker-compose.yml"
flock -n -x "$lock_fd" || die "Another restore is already running for $project."
"${compose[@]}" config --quiet

[[ $(systemctl --system show --property=WorkingDirectory --value "$unit") == "$project/backend" ]] ||
  die "$unit is not configured for this project's backend directory."
backend_user=$(systemctl --system show --property=User --value "$unit")
backend_group=$(systemctl --system show --property=Group --value "$unit")
[[ -n $backend_user ]] || die "$unit must have a dedicated unprivileged User."
backend_uid=$(id -u -- "$backend_user")
[[ $backend_uid != 0 ]] || die "$unit cannot run as root."
as_backend=(runuser -u "$backend_user")
if [[ -n $backend_group ]]; then
  group_entry=$(getent group "$backend_group") || die "Cannot resolve the service group: $backend_group."
  IFS=: read -r _ _ backend_gid _ <<< "$group_entry"
  as_backend+=(-g "$backend_group")
else
  backend_gid=$(id -g -- "$backend_user")
fi
as_backend+=(--)
for file in "$project/backend/.env" "$project/backend/dist/index.js" "$project/frontend/dist/index.html"; do
  "${as_backend[@]}" test -r "$file" || die "$backend_user cannot read required file: $file."
done
"${as_backend[@]}" test -x "${data_dir%/*}" || die "$backend_user cannot traverse the DATA_DIR parent."
if [[ $data_dir != "$default_data" && -d $data_dir ]]; then
  "${as_backend[@]}" test -w "$data_dir" && "${as_backend[@]}" test -x "$data_dir" ||
    die "Existing custom DATA_DIR must be accessible and writable by $backend_user: $data_dir."
fi

orthanc_container() {
  local container deployment
  container=$("${docker_local[@]}" ps --all --filter 'name=^/ris-orthanc$' --format '{{.ID}}') ||
    die "Cannot inspect local Docker containers."
  if [[ -n $container ]]; then
    deployment=$("${docker_local[@]}" inspect --format \
      '{{index .Config.Labels "com.docker.compose.project.working_dir"}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}' \
      "$container") || die "Cannot inspect the existing Orthanc container."
    [[ $deployment == "$project|ris|orthanc" ]] ||
      die "The existing ris-orthanc container belongs to a different deployment."
  fi
  printf '%s' "$container"
}

check_empty_database() {
  local db=$1 offline=$2 result
  result=$(psql "${pg[@]}" --dbname "$db" --no-psqlrc --quiet --no-align --tuples-only \
    --set=ON_ERROR_STOP=1 --set=offline="$offline" <<'SQL'
SET default_transaction_read_only = on;
SET search_path = pg_catalog;
SELECT CASE
  WHEN pg_get_userbyid(datdba) <> current_user OR current_user <> session_user THEN 'not owned by the login role'
  WHEN EXISTS (SELECT FROM pg_namespace WHERE nspname NOT IN ('information_schema', 'public') AND nspname !~ '^pg_')
    OR EXISTS (SELECT FROM pg_depend WHERE refclassid = 'pg_namespace'::regclass
                                   AND refobjid = 'public'::regnamespace)
    OR EXISTS (SELECT FROM pg_extension WHERE extname <> 'plpgsql')
    OR EXISTS (SELECT FROM pg_largeobject_metadata)
    OR EXISTS (SELECT FROM pg_default_acl)
    OR EXISTS (SELECT FROM pg_event_trigger)
    OR EXISTS (SELECT FROM pg_foreign_data_wrapper)
    OR EXISTS (SELECT FROM pg_publication)
  THEN 'not empty'
  WHEN :'offline' = 'yes' AND EXISTS (
    SELECT FROM pg_stat_activity WHERE datid = pg_database.oid AND pid <> pg_backend_pid()
  ) THEN 'still in use by another connection'
  ELSE 'ready'
END
FROM pg_database WHERE datname = current_database();
SQL
  ) || die "Cannot check $db. Pre-create an empty database owned by $pg_user and verify libpq credentials."
  [[ $result == ready ]] || die "Database $db is ${result:-not ready}. Use an empty, quiescent database owned by $pg_user."
}

orthanc_container >/dev/null
check_empty_database "$ris_db" no
check_empty_database "$orthanc_db" no
say "This will stage full local copies, stop $unit and Orthanc, then restore both databases and replace both trees."
say "Existing local trees will be kept as 'previous' in private sibling staging directories."
printf 'Type RESTORE %s to proceed: ' "$stamp"
IFS= read -r confirmation && [[ $confirmation == "RESTORE $stamp" ]] || die "Cancelled; nothing was restored."

orthanc_stage=
data_stage=
downtime=0
phase=staging
finish() {
  local status=$?
  if (( status != 0 )); then
    if (( downtime )); then
      warn "Restore failed during $phase. Keeping the deployment offline."
      systemctl --system stop "$unit" || warn "Could not stop $unit; verify it is stopped manually."
      "${compose[@]}" stop orthanc || warn "Could not stop Orthanc; verify it is stopped manually."
      warn "Inspect: journalctl -u $unit; docker compose logs orthanc (from $project)."
      warn "Each database has its own transaction. A successful earlier restore may already be committed."
      warn "Inspect both databases and both trees before starting services. For a full retry, prepare two empty databases."
      warn "Preserved staging/previous files (if any): $orthanc_stage and $data_stage."
    else
      [[ -z $data_stage ]] || rm -rf --one-file-system -- "$data_stage" || warn "Could not remove $data_stage."
      [[ -z $orthanc_stage ]] || rm -rf --one-file-system -- "$orthanc_stage" || warn "Could not remove $orthanc_stage."
      warn "Restore aborted before downtime; no database or destination tree was changed."
    fi
  fi
  return "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

stage_tree() {
  local name=$1 stage=$2 owner=$3 invalid
  invalid=$(find "$source_root/$name" ! -type d ! -type f -printf 'invalid' -quit) ||
    die "Cannot read the NAS $name tree."
  [[ -z $invalid ]] || die "The NAS $name tree contains a symlink or special file."
  mkdir -- "$stage/new"
  rsync -rt --perms --chmod='Du=rwx,Dgo=,Fu=rw,Fgo=' -- "$source_root/$name/" "$stage/new/"
  chown -R -- "+${owner%:*}:+${owner#*:}" "$stage/new"
}

check_marker
say "Staging both dumps and file trees locally; services are not changed during staging."
orthanc_stage=$(mktemp -d -- "${orthanc_dir%/*}/.ris-restore-orthanc.XXXXXXXX")
data_stage=$(mktemp -d -- "${data_dir%/*}/.ris-restore-data.XXXXXXXX")
for dump in "$ris_dump" "$orthanc_dump"; do
  cp -P -- "$source_root/db/$dump" "$orthanc_stage/$dump"
done
stage_tree orthanc-db "$orthanc_stage" "$orthanc_owner"
stage_tree data "$data_stage" "$backend_uid:$backend_gid"
check_marker
check_archive "$orthanc_stage/$ris_dump" "$ris_db"
check_archive "$orthanc_stage/$orthanc_dump" "$orthanc_db"
# Listing only checks the table of contents. Read both local archives fully
# before taking services down, to detect damaged data segments without SQL writes.
for dump in "$ris_dump" "$orthanc_dump"; do
  pg_restore --exit-on-error --file=/dev/null "$orthanc_stage/$dump" ||
    die "Cannot read all data in staged archive $dump."
done

phase='stopping and checking services'
orthanc_container >/dev/null
downtime=1
systemctl --system stop "$unit"
"${compose[@]}" stop orthanc
[[ $(systemctl --system show --property=ActiveState --value "$unit") == inactive ]] ||
  die "$unit did not reach the inactive state."
container=$(orthanc_container)
if [[ -n $container ]]; then
  container_state=$("${docker_local[@]}" inspect --format '{{.State.Status}}' "$container")
  [[ $container_state == exited || $container_state == created ]] || die "Orthanc did not stop."
fi
check_local_path "$orthanc_dir"
check_local_path "$data_dir"
check_empty_database "$ris_db" yes
check_empty_database "$orthanc_db" yes

for database in "$ris_db" "$orthanc_db"; do
  phase="restoring PostgreSQL database $database"
  say "$phase"
  pg_restore "${pg[@]}" --dbname "$database" --single-transaction --exit-on-error --no-owner \
    "$orthanc_stage/${database}_${stamp}.dump"
done

install_tree() {
  local stage=$1 destination=$2
  if [[ -d $destination ]]; then
    mv -T -- "$destination" "$stage/previous"
    say "Previous files saved at $stage/previous"
  fi
  mv -T -- "$stage/new" "$destination"
}
phase='installing restored file trees'
install_tree "$orthanc_stage" "$orthanc_dir"
install_tree "$data_stage" "$data_dir"
"${as_backend[@]}" test -w "$data_dir" || die "$backend_user cannot write the restored DATA_DIR."

phase='starting Orthanc and the backend'
"${compose[@]}" up -d --wait --wait-timeout 60 orthanc
systemctl --system start "$unit"
systemctl --system is-active --quiet "$unit"
downtime=0
rm -f -- "$orthanc_stage/$ris_dump" "$orthanc_stage/$orthanc_dump" ||
  warn "Could not remove staged archives from $orthanc_stage."
for stage in "$orthanc_stage" "$data_stage"; do
  if [[ ! -d $stage/previous ]]; then
    rmdir -- "$stage" || warn "Could not remove staging directory: $stage."
  fi
done
say "Restore complete. Check /health and verify a known study and any associated case attachment before resuming clinical use."
