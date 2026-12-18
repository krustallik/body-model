import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// The pre-healthcheck release can only be assessed by probing its own readiness endpoint.
const legacyImage = 'sha256:b097cd391b216998cf239a80854540a9007f587a99485a4c6b6f3ba42ce153b0';
const legacySha = '14e5b0ae1c71f6808b3ac5e2a3a19bb93da362c1';
export function observedContainerHealth(container, probe) {
  const health = container?.State?.Health?.Status;
  if (health) return health;
  if (container?.State?.Status !== 'running' || container.Image !== legacyImage
    || container.Config?.Labels?.['org.bodycast.release-sha'] !== legacySha
    || !['/bodycast-app-prod', '/bodycast-app-worker-prod'].includes(container.Name)
    || !/^[a-f0-9]{64}$/.test(container.Id ?? '')) return 'none';
  try { return probe(container.Id) === true ? 'healthy' : 'none'; } catch { return 'none'; }
}
export function probeContainerHealth(container) {
  return observedContainerHealth(container, id => {
    const source = 'const h=require("node:os").hostname();fetch("http://"+h+":3000/api/readiness",{signal:AbortSignal.timeout(5000)}).then(async r=>{const b=await r.json();process.exit(r.ok&&b.status==="ok"&&b.database==="connected"?0:1)}).catch(()=>process.exit(1))';
    execFileSync('docker', ['exec', id, 'node', '-e', source], {stdio:'ignore',timeout:10000});
    return true;
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const id = process.argv[2];
  if (!/^[a-f0-9]{64}$/.test(id ?? '')) throw new Error('Expected full container ID');
  const [container] = JSON.parse(execFileSync('docker',['inspect',id],{encoding:'utf8'}));
  if (container.Id !== id) throw new Error('Container identity changed');
  process.stdout.write(`${probeContainerHealth(container)}\n`);
}
