import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function checkNetworkAlias(networks, alias, expectedId, inspect) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(alias ?? "") || (expectedId && !/^[a-f0-9]{64}$/.test(expectedId))) throw new Error("network alias check arguments are invalid");
  const network = networks?.[0];
  if (!Array.isArray(networks) || networks.length !== 1 || network?.Name !== "gymbeam-internal" || typeof network.Id !== "string" || !network.Id || !network.Containers || typeof network.Containers !== "object" || Array.isArray(network.Containers)) throw new Error("production proxy network inspection is malformed");
  const ids = Object.keys(network.Containers);
  if (ids.some(id => !/^[a-f0-9]{64}$/.test(id))) throw new Error("invalid container identity");
  const matches = [];
  for (const id of ids) {
    const containers = inspect(id);
    const container = containers?.[0];
    const endpoint = container?.NetworkSettings?.Networks?.["gymbeam-internal"];
    if (!Array.isArray(containers) || containers.length !== 1 || container.Id !== id || !endpoint || endpoint.NetworkID !== network.Id || typeof endpoint.EndpointID !== "string" || !endpoint.EndpointID || endpoint.EndpointID !== network.Containers[id].EndpointID || typeof container.Name !== "string" || !("Aliases" in endpoint) || !(endpoint.Aliases === null || Array.isArray(endpoint.Aliases)) || !(endpoint.DNSNames == null || Array.isArray(endpoint.DNSNames))) throw new Error("container network inspection is malformed or changed");
    if ([...(endpoint.Aliases ?? []), ...(endpoint.DNSNames ?? []), container.Name.replace(/^\//, "")].includes(alias)) matches.push(id);
  }
  if (matches.length > 1 || (expectedId ? matches.length !== 1 || matches[0] !== expectedId : matches.length !== 0)) throw new Error(`production proxy network alias ${alias} is duplicated or belongs to the wrong slot`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [alias, expectedId = ""] = process.argv.slice(2);
  checkNetworkAlias(JSON.parse(readFileSync(0, "utf8")), alias, expectedId, id => JSON.parse(execFileSync("bash", ["-c", 'exec docker inspect "$1"', "bodycast-docker-inspect", id], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })));
  process.stdout.write("unique\n");
}
