/**
 * Only arguments declared in a tool's inputSchema are forwarded to the
 * RocketCyber library (which turns every key it receives into a query parameter).
 */

import { describe, it, expect, vi } from "vitest";
import { RocketCyberToolHandler } from "../handlers/tool.handler.js";
import { TOOL_DEFINITIONS } from "../handlers/tool.definitions.js";
import { RocketCyberService } from "../services/rocketcyber.service.js";
import { Logger } from "../utils/logger.js";

const logger = new Logger("error");
const page = { data: [], currentPage: 1, totalPages: 1 };

function makeService() {
  const fn = () => vi.fn().mockResolvedValue(page);
  return {
    testConnection: vi.fn().mockResolvedValue(true),
    getAccount: fn(), listAgents: fn(), listIncidents: fn(), listEvents: fn(),
    getEventSummary: fn(), listFirewalls: fn(), listApps: fn(), getDefender: fn(), getOffice: fn(),
  };
}

const SERVICE_METHOD: Record<string, string> = {
  rocketcyber_get_account: "getAccount",
  rocketcyber_list_agents: "listAgents",
  rocketcyber_list_incidents: "listIncidents",
  rocketcyber_list_events: "listEvents",
  rocketcyber_get_event_summary: "getEventSummary",
  rocketcyber_list_firewalls: "listFirewalls",
  rocketcyber_list_apps: "listApps",
  rocketcyber_get_defender: "getDefender",
  rocketcyber_get_office: "getOffice",
};

describe("declared-arguments allow-list", () => {
  it.each(Object.entries(SERVICE_METHOD))("%s drops undeclared arguments", async (tool, method) => {
    const svc = makeService();
    const handler = new RocketCyberToolHandler(svc as unknown as RocketCyberService, logger);
    const declared = Object.keys(TOOL_DEFINITIONS.find((t) => t.name === tool)!.inputSchema.properties);
    const args: Record<string, unknown> = { undeclaredExtra: "x", anotherExtra: 1, appId: 5, accountId: 7 };
    await handler.callTool(tool, args);
    const m = (svc as any)[method] as ReturnType<typeof vi.fn>;
    expect(m).toHaveBeenCalledTimes(1);
    const forwarded = m.mock.calls[0][0] ?? {};
    expect(forwarded).not.toHaveProperty("undeclaredExtra");
    expect(forwarded).not.toHaveProperty("anotherExtra");
    for (const key of Object.keys(forwarded)) expect(declared).toContain(key);
  });

  it("still forwards declared arguments", async () => {
    const svc = makeService();
    const handler = new RocketCyberToolHandler(svc as unknown as RocketCyberService, logger);
    await handler.callTool("rocketcyber_list_events", { appId: 34, page: 2, extra: "x" });
    expect(svc.listEvents).toHaveBeenCalledWith({ appId: 34, page: 2 });
  });

  it("does not forward verbose to the incidents query", async () => {
    const svc = makeService();
    const handler = new RocketCyberToolHandler(svc as unknown as RocketCyberService, logger);
    await handler.callTool("rocketcyber_list_incidents", { verbose: true, status: "open", extra: "x" });
    expect(svc.listIncidents).toHaveBeenCalledWith({ status: "open" });
  });
});
