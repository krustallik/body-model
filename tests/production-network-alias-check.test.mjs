import { describe, expect, it } from "vitest";
import { checkNetworkAlias } from "../scripts/production-network-alias-check.mjs";
const app = "a".repeat(64), stale = "b".repeat(64), net = "c".repeat(64);
function setup(entries) {
  const containers = Object.fromEntries(entries.map(([id, name, aliases]) => [id, { Name: name, EndpointID: id, IPv4Address: "172.18.0.8/16" }]));
  const details = Object.fromEntries(entries.map(([id, name, aliases]) => [id, [{ Id: id, Name: `/${name}`, NetworkSettings: { Networks: { "gymbeam-internal": { NetworkID: net, EndpointID: id, Aliases: aliases, DNSNames: [name] } } } }]]));
  return { network: [{ Name: "gymbeam-internal", Id: net, Containers: containers }], inspect: id => details[id] };
}
describe("production network alias guard", () => {
  it("accepts a matching slot using real network inspect shape", () => {
    const s = setup([[app, "bodycast-app-prod", null]]);
    expect(() => checkNetworkAlias(s.network, "bodycast-app-prod", app, s.inspect)).not.toThrow();
  });
  it("rejects stale duplicate and candidate aliases", () => {
    const s = setup([[app, "bodycast-app-prod", null], [stale, "rollback", ["bodycast-app-prod", "bodycast-app-candidate"]]]);
    expect(() => checkNetworkAlias(s.network, "bodycast-app-prod", app, s.inspect)).toThrow();
    expect(() => checkNetworkAlias(s.network, "bodycast-app-candidate", "", s.inspect)).toThrow();
  });
  it("rejects missing slot and changed network endpoint", () => {
    const s = setup([[app, "bodycast-app-prod", null]]);
    expect(() => checkNetworkAlias(s.network, "bodycast-app-prod", stale, s.inspect)).toThrow();
    s.network[0].Containers[app].EndpointID = "changed";
    expect(() => checkNetworkAlias(s.network, "bodycast-app-prod", app, s.inspect)).toThrow();
    expect(() => checkNetworkAlias({}, "bodycast-app-prod", app, s.inspect)).toThrow();
  });
});
