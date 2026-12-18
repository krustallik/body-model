import { readFileSync } from "node:fs";

const [alias, expectedContainerId = ""] = process.argv.slice(2);
if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(alias ?? "")
  || (expectedContainerId && !/^[a-f0-9]{64}$/.test(expectedContainerId))) {
  throw new Error("network alias check arguments are invalid");
}
const networks = JSON.parse(readFileSync(0, "utf8"));
if (!Array.isArray(networks) || networks.length !== 1 || !networks[0]?.Containers) {
  throw new Error("production proxy network inspection is malformed");
}
const matches = Object.entries(networks[0].Containers)
  .filter(([, container]) => Array.isArray(container.Aliases) && container.Aliases.includes(alias));
if (matches.length > 1 || (expectedContainerId
  ? matches.length !== 1 || matches[0][0] !== expectedContainerId
  : matches.length !== 0)) {
  throw new Error(`production proxy network alias ${alias} is duplicated or belongs to the wrong slot`);
}
process.stdout.write("unique\n");
