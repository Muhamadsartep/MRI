#!/usr/bin/env bash
# Verified RIS/PACS Backup Restore CLI (Linux/macOS).
#
# Features:
#  - Accepts a snapshot directory, a backup root (containing snapshots/), or a .tar.gz/.tgz archive.
#  - Verifies manifest.json + SHA-256 checksums of every file BEFORE touching DB or disk.
#  - Requires explicit --confirm to mutate anything.
#  - Detects if the RIS backend is running and aborts unless stopped (or --stop-services is passed).
#  - Takes a pre-restore safety snapshot (pg_dump -Fc + DATA_DIR copy) before restoring.
#  - Restores PostgreSQL with `pg_restore --clean --if-exists` and atomically swaps DATA_DIR.
#  - Re-verifies restored file checksums and prints PostgreSQL row counts.
set -euo pipefail
export LC_ALL=C
umask 077

usage() {
  cat <<'EOF'
Usage: bash scripts/restore-backup.sh --source PATH [options] --confirm

Options:
  -s, --source PATH       Backup snapshot directory, backup root (with snapshots/),
                          or .tar.gz/.tgz archive (required).
      --snapshot ID       Specific snapshot ID (YYYY-MM-DD_HHmmss_mmm) when --source
                          points to a backup root containing snapshots/.
      --database-url URL  PostgreSQL connection URL (defaults to DATABASE_URL env
                          or backend/.env DATABASE_URL).
      --pg-host HOST      Override PostgreSQL host (default: from URL or 127.0.0.1).
      --pg-port PORT      Override PostgreSQL port (default: from URL or 5432).
      --pg-user USER      Override PostgreSQL user (default: from URL or ris).
      --pg-db NAME        Override PostgreSQL database (default: from URL or ris).
      --data-dir PATH     Target DATA_DIR to restore (default: backend/data or DATA_DIR).
      --safety-dir PATH   Directory to store pre-restore safety snapshot
                          (default: <project>/restore-safety/<timestamp>).
      --app-port PORT     Backend HTTP port to check for a running server (default: 3001).
      --stop-services     Stop systemd ris-backend.service (and orthanc if restoring Orthanc)
                          before restoring.
      --restore-orthanc   Also restore orthanc_index.dump (and orthanc-db/ if present).
      --confirm           Required to execute the restore. Without --confirm, only
                          verification and dry-run checks are performed.
  -h, --help              Show this help.
EOF
}

say()  { printf '%s\n' "$*"; }
warn() { printf 'WARN: %s\n' "$*" >&2; }
die()  { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

source_path=""
snapshot_id=""
database_url="${DATABASE_URL:-}"
pg_host=""
pg_port=""
pg_user=""
pg_db=""
data_dir="${DATA_DIR:-}"
safety_dir=""
app_port="${PORT:-3001}"
stop_services=0
restore_orthanc=0
confirmed=0

while (( $# )); do
  case $1 in
    -h|--help) usage; exit 0 ;;
    --confirm) confirmed=1; shift ;;
    --stop-services) stop_services=1; shift ;;
    --restore-orthanc) restore_orthanc=1; shift ;;
    -s|--source|--snapshot|--database-url|--pg-host|--pg-port|--pg-user|--pg-db|--data-dir|--safety-dir|--app-port)
      [[ $# -ge 2 && -n $2 ]] || die "$1 requires a value (see --help)."
      case $1 in
        -s|--source) source_path=$2 ;;
        --snapshot) snapshot_id=$2 ;;
        --database-url) database_url=$2 ;;
        --pg-host) pg_host=$2 ;;
        --pg-port) pg_port=$2 ;;
        --pg-user) pg_user=$2 ;;
        --pg-db) pg_db=$2 ;;
        --data-dir) data_dir=$2 ;;
        --safety-dir) safety_dir=$2 ;;
        --app-port) app_port=$2 ;;
      esac
      shift 2 ;;
    -*) die "Unknown option: $1 (see --help)." ;;
    *)
      if [[ -z $source_path ]]; then source_path=$1; shift
      else die "Unexpected argument: $1"; fi ;;
  esac
done

[[ -n $source_path ]] || die "--source is required (see --help)."
[[ -e $source_path ]] || die "Backup source does not exist: $source_path"

for tool in node pg_dump pg_restore psql tar; do
  command -v "$tool" >/dev/null || die "Required command not found: $tool"
done

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project_dir=$(cd -- "$script_dir/.." && pwd -P)

# Load backend/.env defaults (only if not already provided on CLI/env)
env_file="$project_dir/backend/.env"
if [[ -f $env_file ]]; then
  if [[ -z $database_url ]]; then
    database_url=$(node -e '
      const fs = require("fs");
      const text = fs.readFileSync(process.argv[1], "utf8");
      for (const line of text.split(/\r?\n/)) {
        const m = /^\s*DATABASE_URL\s*=\s*(.+?)\s*$/.exec(line);
        if (m) { process.stdout.write(m[1].replace(/^["'\'']|["'\'']$/g, "")); break; }
      }
    ' "$env_file" || true)
  fi
  if [[ -z $data_dir ]]; then
    env_data_dir=$(node -e '
      const fs = require("fs");
      const text = fs.readFileSync(process.argv[1], "utf8");
      for (const line of text.split(/\r?\n/)) {
        const m = /^\s*DATA_DIR\s*=\s*(.+?)\s*$/.exec(line);
        if (m) { process.stdout.write(m[1].replace(/^["'\'']|["'\'']$/g, "")); break; }
      }
    ' "$env_file" || true)
    if [[ -n $env_data_dir ]]; then
      if [[ $env_data_dir == /* ]]; then data_dir=$env_data_dir
      else data_dir="$project_dir/backend/$env_data_dir"; fi
    fi
  fi
fi

data_dir=${data_dir:-"$project_dir/backend/data"}
data_dir=$(node -e 'const path=require("path"); console.log(path.resolve(process.argv[1]))' "$data_dir")
[[ $data_dir != "/" ]] || die "Refusing to use / as DATA_DIR."

database_url=${database_url:-"postgresql://ris:ris_dev_password@localhost:5432/ris?schema=public"}
eval "$(node -e '
  const u = new URL(process.argv[1]);
  const db = decodeURIComponent(u.pathname.replace(/^\//, ""));
  const out = {
    URL_HOST: u.hostname.replace(/^\[|\]$/g, "") || "localhost",
    URL_PORT: u.port || "5432",
    URL_USER: decodeURIComponent(u.username || "ris"),
    URL_PASS: decodeURIComponent(u.password || ""),
    URL_DB: db || "ris"
  };
  for (const [k, v] of Object.entries(out)) {
    console.log(`${k}=${JSON.stringify(v)}`);
  }
' "$database_url")"

pg_host=${pg_host:-$URL_HOST}
pg_port=${pg_port:-$URL_PORT}
pg_user=${pg_user:-$URL_USER}
pg_db=${pg_db:-$URL_DB}
pg_pass=${PGPASSWORD:-$URL_PASS}

tmp_extract=""
cleanup() {
  if [[ -n $tmp_extract && -d $tmp_extract ]]; then
    rm -rf -- "$tmp_extract" || true
  fi
}
trap cleanup EXIT

# ── 1. Resolve snapshot directory ─────────────────────────────────────────────────────────────────────
backup_root=""
snapshot_dir=""

if [[ -f $source_path ]]; then
  case "$source_path" in
    *.tar.gz|*.tgz)
      tmp_extract=$(mktemp -d "${TMPDIR:-/tmp}/ris-restore-extract.XXXXXXXX")
      say "Extracting archive: $source_path"
      tar -xzf "$source_path" -C "$tmp_extract"
      if [[ -f $tmp_extract/manifest.json ]]; then
        snapshot_dir=$tmp_extract
      else
        mapfile -t found < <(find "$tmp_extract" -mindepth 2 -maxdepth 2 -name manifest.json -type f)
        (( ${#found[@]} == 1 )) || die "Expected one manifest.json inside archive, found ${#found[@]}."
        snapshot_dir=$(dirname -- "${found[0]}")
      fi
      ;;
    *) die "Unsupported archive file (expected .tar.gz or .tgz): $source_path" ;;
  esac
elif [[ -d $source_path ]]; then
  if [[ -f $source_path/manifest.json ]]; then
    snapshot_dir=$(cd -- "$source_path" && pwd -P)
  elif [[ -d $source_path/snapshots ]]; then
    backup_root=$(cd -- "$source_path" && pwd -P)
    if [[ -n $snapshot_id ]]; then
      snapshot_dir="$backup_root/snapshots/$snapshot_id"
    else
      latest=$(find "$backup_root/snapshots" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended -regex '.*/[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{6}_[0-9]{3}$' | sort -r | head -n 1 || true)
      [[ -n $latest ]] || die "No completed snapshots found in $backup_root/snapshots"
      snapshot_dir=$latest
    fi
  else
    die "Directory contains neither manifest.json nor snapshots/: $source_path"
  fi
else
  die "Invalid backup source: $source_path"
fi

[[ -f $snapshot_dir/manifest.json ]] || die "Missing manifest.json in $snapshot_dir"

# ── 2. Verify SHA-256 checksums BEFORE touching anything ──────────────────────────────────────────────
say "Verifying manifest and SHA-256 checksums in: $snapshot_dir"
verify_json=$(node -e '
  const crypto = require("crypto");
  const fs = require("fs");
  const path = require("path");

  const root = path.resolve(process.argv[1]);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  if (manifest.format !== "ris-backup-snapshot" || manifest.version !== 1 || !Array.isArray(manifest.files)) {
    throw new Error("Invalid manifest.json format or version");
  }

  const sorted = [...manifest.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const sumsText = sorted.map((f) => `${f.sha256}  ${f.path}\n`).join("");
  const expectedDigest = crypto.createHash("sha256").update(sumsText, "utf8").digest("hex");
  if (manifest.digestSha256 !== expectedDigest) {
    throw new Error(`Manifest digest mismatch (expected ${expectedDigest}, got ${manifest.digestSha256})`);
  }

  const sumsFile = path.join(root, "SHA256SUMS");
  if (fs.existsSync(sumsFile) && fs.readFileSync(sumsFile, "utf8") !== sumsText) {
    throw new Error("SHA256SUMS file does not match manifest.json");
  }

  let risDump = null;
  let orthancDump = null;
  for (const entry of sorted) {
    if (!entry.path || entry.path.startsWith("/") || entry.path.includes("\\") || entry.path.split("/").some((p) => !p || p === "." || p === "..")) {
      throw new Error(`Unsafe path in manifest: ${entry.path}`);
    }
    const full = path.resolve(root, ...entry.path.split("/"));
    if (!full.startsWith(root + path.sep)) throw new Error(`Path traversal in manifest: ${entry.path}`);
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`Not a regular file: ${entry.path}`);
    if (st.size !== entry.sizeBytes) throw new Error(`Size mismatch for ${entry.path}: expected ${entry.sizeBytes}, got ${st.size}`);
    const actualHash = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    if (actualHash !== entry.sha256) throw new Error(`SHA-256 mismatch for ${entry.path}`);
    if (entry.path.startsWith("db/") && entry.path.endsWith(".dump")) {
      if (manifest.database && entry.path === `db/${manifest.database.risDb}.dump`) risDump = entry.path;
      else if (manifest.database && manifest.database.orthancIndexDb && entry.path === `db/${manifest.database.orthancIndexDb}.dump`) orthancDump = entry.path;
      else if (!risDump) risDump = entry.path;
    }
  }
  if (!risDump) throw new Error("No RIS PostgreSQL dump found in manifest.json");

  console.log(JSON.stringify({
    id: manifest.id,
    createdAt: manifest.createdAt,
    digestSha256: manifest.digestSha256,
    totalFiles: manifest.totalFiles,
    totalSizeBytes: manifest.totalSizeBytes,
    risDump,
    orthancDump,
    orthancDbName: manifest.database ? manifest.database.orthancIndexDb : null,
  }));
' "$snapshot_dir") || die "Checksum verification failed!"

eval "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(`SNAP_ID=${JSON.stringify(d.id)}`);
  console.log(`SNAP_CREATED=${JSON.stringify(d.createdAt)}`);
  console.log(`SNAP_DIGEST=${JSON.stringify(d.digestSha256)}`);
  console.log(`SNAP_FILES=${JSON.stringify(String(d.totalFiles))}`);
  console.log(`SNAP_BYTES=${JSON.stringify(String(d.totalSizeBytes))}`);
  console.log(`RIS_DUMP_REL=${JSON.stringify(d.risDump)}`);
  console.log(`ORTHANC_DUMP_REL=${JSON.stringify(d.orthancDump || "")}`);
  console.log(`ORTHANC_DB_NAME=${JSON.stringify(d.orthancDbName || "orthanc_index")}`);
' "$verify_json")"

ris_dump_file="$snapshot_dir/$RIS_DUMP_REL"
pg_restore --list "$ris_dump_file" >/dev/null || die "pg_restore --list failed on $RIS_DUMP_REL"
if [[ -n $ORTHANC_DUMP_REL ]]; then
  pg_restore --list "$snapshot_dir/$ORTHANC_DUMP_REL" >/dev/null || die "pg_restore --list failed on $ORTHANC_DUMP_REL"
fi

say "Checksum verification PASSED: $SNAP_FILES files ($SNAP_BYTES bytes), digest $SNAP_DIGEST"
say "Restore plan:"
say "  Snapshot ID   : $SNAP_ID (created $SNAP_CREATED)"
say "  RIS DB        : $RIS_DUMP_REL -> $pg_host:$pg_port/$pg_db (user $pg_user)"
say "  App data      : data/ -> $data_dir"
if [[ -n $ORTHANC_DUMP_REL && $restore_orthanc -eq 1 ]]; then
  say "  Orthanc DB    : $ORTHANC_DUMP_REL -> $pg_host:$pg_port/$ORTHANC_DB_NAME"
fi

if (( ! confirmed )); then
  say ""
  say "Verification succeeded. Pass --confirm to execute the restore (no changes were made)."
  exit 2
fi

# ── 3. Check if app / services are running ────────────────────────────────────────────────────────────
service_running=0
if command -v systemctl >/dev/null 2>&1; then
  if systemctl is-active --quiet ris-backend.service 2>/dev/null; then
    service_running=1
  fi
fi

port_busy() {
  node -e '
    const net = require("net");
    const s = net.connect({ host: "127.0.0.1", port: Number(process.argv[1]) });
    const done = (code) => { s.destroy(); process.exit(code); };
    s.setTimeout(1000, () => done(1));
    s.on("connect", () => done(0));
    s.on("error", () => done(1));
  ' "$1"
}

if (( stop_services )); then
  if (( service_running )); then
    say "Stopping ris-backend.service..."
    systemctl stop ris-backend.service
    service_running=0
  fi
  if (( restore_orthanc )) && command -v docker >/dev/null 2>&1 && [[ -f $project_dir/docker-compose.yml ]]; then
    say "Stopping Orthanc container..."
    docker compose -f "$project_dir/docker-compose.yml" stop orthanc || true
  fi
fi

if (( service_running )); then
  die "ris-backend.service is currently running. Stop it first or pass --stop-services."
fi
if port_busy "$app_port"; then
  die "A process is actively listening on port $app_port. Stop the RIS backend before restoring."
fi

# ── 4. Pre-restore safety snapshot ────────────────────────────────────────────────────────────────────
export PGPASSWORD="$pg_pass"
export PGCONNECT_TIMEOUT=15
pg_opts=(--host "$pg_host" --port "$pg_port" --username "$pg_user")

safety_stamp=$(date +%Y-%m-%d_%H%M%S)
safety_dir=${safety_dir:-"$project_dir/restore-safety/$safety_stamp"}
mkdir -p "$safety_dir"

say "Taking pre-restore safety snapshot in: $safety_dir"
if psql "${pg_opts[@]}" --dbname "$pg_db" -c "SELECT 1;" >/dev/null 2>&1; then
  pg_dump "${pg_opts[@]}" --dbname "$pg_db" -Fc --no-password --file "$safety_dir/pre-restore-${pg_db}.dump"
  say "  Saved current DB dump: $safety_dir/pre-restore-${pg_db}.dump"
else
  warn "Target database $pg_db could not be queried for safety dump (will attempt restore anyway)."
fi

if [[ -d $data_dir ]]; then
  cp -a "$data_dir" "$safety_dir/pre-restore-data"
  say "  Saved current DATA_DIR: $safety_dir/pre-restore-data"
fi

# ── 5. Restore PostgreSQL + DATA_DIR ──────────────────────────────────────────────────────────────────
say "Restoring PostgreSQL database '$pg_db' using pg_restore --clean --if-exists..."
pg_restore "${pg_opts[@]}" --dbname "$pg_db" --clean --if-exists --no-owner --no-privileges --exit-on-error "$ris_dump_file"

if (( restore_orthanc )) && [[ -n $ORTHANC_DUMP_REL ]]; then
  say "Restoring Orthanc index database '$ORTHANC_DB_NAME'..."
  if psql "${pg_opts[@]}" --dbname "$ORTHANC_DB_NAME" -c "SELECT 1;" >/dev/null 2>&1; then
    pg_dump "${pg_opts[@]}" --dbname "$ORTHANC_DB_NAME" -Fc --no-password --file "$safety_dir/pre-restore-${ORTHANC_DB_NAME}.dump"
  fi
  pg_restore "${pg_opts[@]}" --dbname "$ORTHANC_DB_NAME" --clean --if-exists --no-owner --no-privileges --exit-on-error "$snapshot_dir/$ORTHANC_DUMP_REL"
  if [[ -n $backup_root && -d $backup_root/orthanc-db ]]; then
    orthanc_dest="$project_dir/orthanc-db"
    if [[ -d $orthanc_dest ]]; then
      cp -a "$orthanc_dest" "$safety_dir/pre-restore-orthanc-db"
    fi
    mkdir -p "$orthanc_dest"
    rsync -a "$backup_root/orthanc-db/" "$orthanc_dest/"
    say "  Synced orthanc-db/ to $orthanc_dest"
  fi
fi

say "Restoring DATA_DIR atomically to: $data_dir"
data_parent=$(dirname -- "$data_dir")
mkdir -p "$data_parent"
data_stage=$(mktemp -d "$data_parent/.ris-data-restore.XXXXXXXX")
if [[ -d $snapshot_dir/data ]]; then
  cp -a "$snapshot_dir/data/." "$data_stage/"
fi
if [[ -d $data_dir ]]; then
  rm -rf -- "$data_dir"
fi
mv -T -- "$data_stage" "$data_dir"

# ── 6. Post-restore verification summary ──────────────────────────────────────────────────────────────
say "Running post-restore verification..."
verified_files=$(node -e '
  const crypto = require("crypto");
  const fs = require("fs");
  const path = require("path");

  const snapRoot = path.resolve(process.argv[1]);
  const restoredData = path.resolve(process.argv[2]);
  const manifest = JSON.parse(fs.readFileSync(path.join(snapRoot, "manifest.json"), "utf8"));
  let count = 0;
  for (const entry of manifest.files) {
    if (!entry.path.startsWith("data/")) continue;
    const rel = entry.path.slice("data/".length);
    const full = path.resolve(restoredData, ...rel.split("/"));
    if (!full.startsWith(restoredData + path.sep)) throw new Error("Unsafe path");
    const st = fs.statSync(full);
    if (st.size !== entry.sizeBytes) throw new Error(`Size mismatch after restore: ${entry.path}`);
    const actual = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    if (actual !== entry.sha256) throw new Error(`SHA-256 mismatch after restore: ${entry.path}`);
    count += 1;
  }
  console.log(count);
' "$snapshot_dir" "$data_dir")

db_counts=$(psql "${pg_opts[@]}" --dbname "$pg_db" --no-psqlrc --quiet --tuples-only --no-align -c "
  SELECT
    (SELECT count(*) FROM \"User\") || '|' ||
    (SELECT count(*) FROM \"ExamCatalog\") || '|' ||
    (SELECT count(*) FROM \"ReportTemplate\") || '|' ||
    (SELECT count(*) FROM \"Case\") || '|' ||
    (SELECT count(*) FROM \"CaseAddendum\") || '|' ||
    (SELECT count(*) FROM \"CaseAttachment\") || '|' ||
    (SELECT count(*) FROM \"AuditLog\");
")

IFS='|' read -r c_users c_exams c_tpl c_cases c_add c_att c_audit <<< "$db_counts"

say ""
say "=== RESTORE VERIFICATION SUMMARY ==="
say "  Snapshot ID        : $SNAP_ID"
say "  Manifest SHA-256   : $SNAP_DIGEST"
say "  Restored DATA_DIR  : $data_dir ($verified_files file(s) SHA-256 verified)"
say "  Restored Database  : $pg_db ($pg_host:$pg_port)"
say "    Users            : $c_users"
say "    ExamCatalog      : $c_exams"
say "    ReportTemplates  : $c_tpl"
say "    Cases            : $c_cases"
say "    CaseAddendums    : $c_add"
say "    CaseAttachments  : $c_att"
say "    AuditLogs        : $c_audit"
say "  Safety Snapshot    : $safety_dir"
say "===================================="
