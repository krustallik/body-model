import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const temporaryRoots = [];
const releaseSha = "a".repeat(40);
const bashPathCache = new Map();

function resolveBash() {
  if (process.platform !== "win32") {
    const result = spawnSync("bash", ["--noprofile", "--norc", "-c", "exit 0"], { encoding: "utf8" });
    return !result.error && result.status === 0 ? "bash" : null;
  }
  const where = spawnSync("where.exe", ["git"], { encoding: "utf8" });
  const gitExe = where.stdout?.split(/\r?\n/).find((entry) => entry.toLowerCase().endsWith("\\git.exe"));
  if (!gitExe) return null;
  const gitBash = path.resolve(path.dirname(gitExe), "..", "bin", "bash.exe");
  if (!existsSync(gitBash)) return null;
  const result = spawnSync(gitBash, ["--noprofile", "--norc", "-c", "exit 0"], { encoding: "utf8" });
  return !result.error && result.status === 0 ? gitBash : null;
}

const bashExecutable = resolveBash();
const bashAvailable = bashExecutable !== null;

function bashPath(value) {
  if (process.platform !== "win32") return value;
  if (value.startsWith("/")) return value;
  if (bashPathCache.has(value)) return bashPathCache.get(value);
  const converted = spawnSync(bashExecutable, ["--noprofile", "--norc", "-c", 'cygpath -u "$1"', "cygpath", value], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (converted.error || converted.status !== 0) throw new Error(`Could not convert Windows path for Git Bash: ${value}`);
  const bashValue = converted.stdout.trim();
  if (!existsSync(value) || lstatSync(value).isSymbolicLink()) {
    bashPathCache.set(value, bashValue);
    return bashValue;
  }
  const canonical = spawnSync(bashExecutable, ["--noprofile", "--norc", "-c", 'realpath -e -- "$1"', "realpath", bashValue], {
    encoding: "utf8",
    windowsHide: true,
  });
  const resolved = !canonical.error && canonical.status === 0 ? canonical.stdout.trim() : bashValue;
  bashPathCache.set(value, resolved);
  return resolved;
}

function environment(home, overrides = {}) {
  const result = { ...process.env, HOME: bashPath(home) };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete result[key];
    else result[key] = value;
  }
  return result;
}

function runBash(fixture, source, args = [], env = {}) {
  if (!bashExecutable) throw new Error("The test requires the resolved Git Bash executable.");
  return spawnSync(bashExecutable, ["--noprofile", "--norc", "-c", source, "rehearsal-fs-test", ...args], {
    cwd: fixture.repo,
    encoding: "utf8",
    env: environment(fixture.home, env),
    windowsHide: true,
  });
}

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "bodycast-rehearsal-fs-"));
  temporaryRoots.push(root);
  const home = path.join(root, "home");
  const repo = path.join(home, "checkout");
  const cache = path.join(home, ".cache", "bodycast-rehearsal");
  const perRun = path.join(cache, `41001-1-${releaseSha.slice(0, 12)}`);
  const runtime = path.join(perRun, "run");
  const state = path.join(perRun, "state");
  mkdirSync(repo, { recursive: true });
  mkdirSync(cache, { recursive: true });
  execFileSync("git", ["init", "--quiet", repo], { stdio: "ignore" });
  return { root, home, repo, cache, runtime, state };
}

function chmodPath(target, mode) {
  const result = spawnSync(bashExecutable, ["--noprofile", "--norc", "-c", 'chmod -- "$1" "$2"', "chmod-test", mode, bashPath(target)], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`Could not chmod fixture path ${target}: ${result.stderr || result.error?.message || result.status}`);
  }
}

function privateDirectory(target, mode = "700") {
  mkdirSync(target, { recursive: true });
  chmodPath(target, mode);
  return target;
}

function runRuntime(f, directory, { isolated = "1", fakeBin, statEnvironment = {} } = {}) {
  const script = bashPath(path.resolve("scripts/production-deploy-attestation.sh"));
  const env = {
    BODYCAST_ISOLATED_REHEARSAL: isolated,
    BODYCAST_REHEARSAL_RUNTIME_DIRECTORY: directory === undefined ? undefined : bashPath(directory),
    ...statEnvironment,
  };
  if (fakeBin) {
    return runBash(f, 'PATH="$1:$PATH"; export PATH; source "$2"; bodycast_deploy_runtime_directory',
      [bashPath(fakeBin), script], env);
  }
  return runBash(f, 'source "$1"; bodycast_deploy_runtime_directory', [script], env);
}

function runMarker(f, directory, { isolated = "1", fakeBin, statEnvironment = {} } = {}) {
  const script = bashPath(path.resolve("scripts/production-release-marker.sh"));
  const env = {
    BODYCAST_ISOLATED_REHEARSAL: isolated,
    BODYCAST_REHEARSAL_STATE_DIRECTORY: directory === undefined ? undefined : bashPath(directory),
    ...statEnvironment,
  };
  const command = 'source "$1"; printf "%s\\n" "$BODYCAST_RECOVERY_MARKER_V2_PATH"';
  if (fakeBin) {
    return runBash(f, `PATH="$1:$PATH"; export PATH; source "$2"; printf "%s\\n" "$BODYCAST_RECOVERY_MARKER_V2_PATH"`,
      [bashPath(fakeBin), script], env);
  }
  return runBash(f, command, [script], env);
}

function currentUid(f) {
  const result = runBash(f, "id -u");
  if (result.status !== 0) throw new Error(`Could not determine fixture UID: ${result.stderr}`);
  return result.stdout.trim();
}

function addStatShim(f, bin, targets) {
  mkdirSync(bin, { recursive: true });
  const realStat = runBash(f, "command -v stat").stdout.trim();
  const script = [
    "#!/usr/bin/env bash",
    'if [[ "$1" == "-c" ]]; then',
    '  for index in 1 2 3; do',
    '    target_name="REHEARSAL_STAT_TARGET_${index}"',
    '    mode_name="REHEARSAL_STAT_MODE_${index}"',
    '    owner_name="REHEARSAL_STAT_OWNER_${index}"',
    '    target="${!target_name}"',
    '    [[ -n "$target" && "$3" == "$target" ]] || continue',
    '    mode="${!mode_name}"',
    '    owner="${!owner_name}"',
    '    case "$2" in',
    '      %a) printf \'%s\\n\' "$mode"; exit 0 ;;',
    '      %u) printf \'%s\\n\' "$owner"; exit 0 ;;',
    '    esac',
    '  done',
    'fi',
    'exec "$REHEARSAL_REAL_STAT" "$@"',
    "",
  ].join("\n");
  writeExecutable(path.join(bin, "stat"), script);
  const statEnvironment = { REHEARSAL_REAL_STAT: realStat };
  targets.slice(0, 3).forEach((target, index) => {
    const slot = index + 1;
    statEnvironment[`REHEARSAL_STAT_TARGET_${slot}`] = bashPath(target.path);
    statEnvironment[`REHEARSAL_STAT_MODE_${slot}`] = target.mode;
    statEnvironment[`REHEARSAL_STAT_OWNER_${slot}`] = target.owner;
  });
  return { fakeBin: bin, statEnvironment };
}

function writeExecutable(target, content) {
  writeFileSync(target, content);
  chmodPath(target, "700");
}

function resolvePython() {
  const candidates = process.platform === "win32"
    ? [{ command: "python", args: [] }, { command: "python3", args: [] }, { command: "py", args: ["-3"] }]
    : [{ command: "python3", args: [] }, { command: "python", args: [] }];
  for (const candidate of candidates) {
    const result = spawnSync(candidate.command, [...candidate.args, "--version"], { encoding: "utf8" });
    if (!result.error && result.status === 0) return candidate;
  }
  return null;
}

const python = resolvePython();

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("isolated rehearsal runtime and marker directory overrides", () => {
  it.skipIf(!bashAvailable)("keeps production /run and /var/lib marker defaults unless the rehearsal value is exactly 1", () => {
    const f = fixture();
    privateDirectory(f.runtime);
    privateDirectory(f.state);
    const runtime = runRuntime(f, f.runtime, { isolated: "true" });
    expect(runtime.status, runtime.stderr).toBe(0);
    expect(runtime.stdout.trim()).toBe("/run");
    const marker = runMarker(f, f.state, { isolated: "true" });
    expect(marker.status, marker.stderr).toBe(0);
    expect(marker.stdout.trim()).toBe("/var/lib/bodycast/recovery/marker-v2.json");
  });

  it.skipIf(!bashAvailable)("accepts owned mode-700 rehearsal runtime and state directories under the unique temporary home", () => {
    const f = fixture();
    privateDirectory(f.runtime, "700");
    privateDirectory(f.state, "700");
    // Git Bash maps NTFS ACL permissions coarsely; emulate only its POSIX stat fields there.
    const metadata = process.platform === "win32"
      ? addStatShim(f, path.join(f.root, "fake-stat-bin"), [
        { path: f.runtime, mode: "700", owner: currentUid(f) },
        { path: f.state, mode: "700", owner: currentUid(f) },
      ])
      : {};
    const runtime = runRuntime(f, f.runtime, metadata);
    expect(runtime.status, `${runtime.stdout}\n${runtime.stderr}`).toBe(0);
    expect(runtime.stdout.trim()).toBe(bashPath(f.runtime));
    const marker = runMarker(f, f.state, metadata);
    expect(marker.status, `${marker.stdout}\n${marker.stderr}`).toBe(0);
    expect(marker.stdout.trim()).toBe(`${bashPath(f.state)}/recovery-marker-v2.json`);
  });

  it.skipIf(!bashAvailable)("fails closed for missing, outside-home, noncanonical, wrong-mode and wrong-owner paths", () => {
    for (const scenario of ["missing", "outside-home", "noncanonical", "wrong-mode", "wrong-owner"]) {
      const f = fixture();
      const invalid = (kind) => {
        const target = path.join(f.cache, `${kind}-${scenario}`);
        if (scenario === "missing") return `${bashPath(f.cache)}/${kind}-${scenario}`;
        if (scenario === "outside-home") return privateDirectory(path.join(f.root, `${kind}-outside`));
        if (scenario === "noncanonical") {
          privateDirectory(target);
          return `${bashPath(target)}/.`;
        }
        if (scenario === "wrong-mode") return privateDirectory(target, "755");
        if (scenario === "wrong-owner") return privateDirectory(target, "700");
        throw new Error(`Unexpected scenario ${scenario}`);
      };
      const runtimePath = invalid("runtime");
      const statePath = invalid("state");
      let metadata = {};
      if (scenario === "wrong-owner" || (scenario === "wrong-mode" && process.platform === "win32")) {
        const uid = currentUid(f);
        const owner = scenario === "wrong-owner" ? (uid === "0" ? "1" : "0") : uid;
        const mode = scenario === "wrong-mode" ? "755" : "700";
        metadata = addStatShim(f, path.join(f.root, "fake-stat-bin"), [
          { path: runtimePath, mode, owner },
          { path: statePath, mode, owner },
        ]);
      }
      const runtime = runRuntime(f, runtimePath, metadata);
      expect(runtime.status, `${scenario} runtime path must fail closed`).not.toBe(0);
      expect(runtime.stderr).toContain("private runtime directory");
      const marker = runMarker(f, statePath, metadata);
      expect(marker.status, `${scenario} marker path must fail closed`).not.toBe(0);
      expect(marker.stderr).toContain("private state directory");
    }

    const f = fixture();
    const runtime = runRuntime(f, undefined);
    expect(runtime.status).not.toBe(0);
    expect(runtime.stderr).toContain("private runtime directory");
    const marker = runMarker(f, undefined);
    expect(marker.status).not.toBe(0);
    expect(marker.stderr).toContain("private state directory");
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects symlinked runtime and state directories when supported", (context) => {
    const f = fixture();
    const runtimeTarget = privateDirectory(path.join(f.cache, "runtime-target"));
    const stateTarget = privateDirectory(path.join(f.cache, "state-target"));
    const runtimeLink = path.join(f.cache, "runtime-link");
    const stateLink = path.join(f.cache, "state-link");
    try {
      symlinkSync(runtimeTarget, runtimeLink, "dir");
      symlinkSync(stateTarget, stateLink, "dir");
    } catch (error) {
      if (process.platform === "win32" && ["EPERM", "EACCES", "UNKNOWN"].includes(error?.code)) {
        context.skip("This Windows filesystem does not permit test symlinks.");
        return;
      }
      throw error;
    }
    const runtime = runRuntime(f, `${bashPath(f.cache)}/runtime-link`);
    expect(runtime.status).not.toBe(0);
    expect(runtime.stderr).toContain("private runtime directory");
    const marker = runMarker(f, `${bashPath(f.cache)}/state-link`);
    expect(marker.status).not.toBe(0);
    expect(marker.stderr).toContain("private state directory");
  });
});

describe("rehearsal versus production OIDC policy", () => {
  // Claim-level audience, workflow-ref, and environment checks live in the dedicated verifier suite.
  it("keeps production as default and routes only explicit rehearsal mode to rehearsal policy", () => {
    const source = readFileSync(path.resolve("scripts/production-deploy-attestation.sh"), "utf8");
    expect(source).toContain('policy="production"');
    expect(source).toContain('if [[ "${BODYCAST_ISOLATED_REHEARSAL:-0}" == "1" ]]; then policy="rehearsal"; fi');
    expect(source).toContain('--policy "$policy"');
    expect(source).toContain('BODYCAST_PRODUCTION_DEPLOY_ATTESTATION=*');
    expect(source).toContain('BODYCAST_REHEARSAL_DEPLOY_ATTESTATION=*');
  });
});
describe("rootless Docker CLI selection guard", () => {
  it.skipIf(!python)("clears inherited Docker context/TLS overrides before Docker and requires exact rootless option membership", () => {
    const source = [
      readFileSync(path.resolve("scripts/deploy-rehearsal.sh"), "utf8"),
      readFileSync(path.resolve("scripts/deploy-rehearsal/environment.sh"), "utf8"),
    ].join("\n");
    const unsetAt = source.indexOf("unset DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH");
    const hostAt = source.indexOf('export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"');
    const securityQueryAt = source.indexOf('docker_security_options="$(docker info --format');
    expect(unsetAt).toBeGreaterThanOrEqual(0);
    expect(hostAt).toBeGreaterThan(unsetAt);
    expect(securityQueryAt).toBeGreaterThan(hostAt);

    const guard = source.match(/python3 - "\$docker_security_options" <<'PY'\r?\n([\s\S]*?)\r?\nPY/);
    expect(guard).not.toBeNull();
    expect(guard[1]).toContain('"name=rootless" not in options');

    const f = fixture();
    const guardFile = path.join(f.root, "docker-security-options-guard.py");
    writeFileSync(guardFile, guard[1]);
    const runGuard = (options) => spawnSync(python.command, [...python.args, guardFile, JSON.stringify(options)], {
      encoding: "utf8",
      windowsHide: true,
    });
    expect(runGuard(["name=seccomp", "name=rootless"]).status).toBe(0);
    expect(runGuard(["name=seccomp", "name=rootlesskit"]).status).not.toBe(0);
    expect(runGuard({ name: "rootless" }).status).not.toBe(0);
  });
});
