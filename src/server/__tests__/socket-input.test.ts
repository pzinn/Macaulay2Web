import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Socket } from "socket.io";
import { Client } from "../client";
import { logger } from "../logger";
import { socketInputAction } from "../server";

vi.mock("../logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn() },
}));

const userAgent = "test-agent\n" + "x".repeat(300);
const socket = {
  id: "test-socket",
  handshake: {
    address: "127.0.0.1",
    headers: { "user-agent": userAgent },
  },
  conn: { transport: { name: "websocket" } },
} as unknown as Socket;

const setup = () => {
  const client = new Client("sender");
  const write = vi.fn();
  client.channel = {
    writable: true,
    stdin: { write },
  } as unknown as Client["channel"];
  client.instance = {
    clientId: client.id,
    host: "localhost",
    port: 22,
    username: "test",
    sshKey: "",
    lastActiveTime: 0,
    numInputs: 0,
    unusedReapEligible: true,
  };
  client.outputProtection.bytesThisInput = 100;
  client.controlOutputBuffer = "pending completion";
  return { client, write, handle: socketInputAction(socket, client) };
};

beforeEach(() => vi.clearAllMocks());

describe("incoming terminal input", () => {
  const invalid: [string, unknown, string][] = [
    ["missing input", undefined, "undefined"],
    ["null", null, "null"],
    ["zero", 0, "number"],
    ["boolean", true, "boolean"],
    ["object", { text: "private payload" }, "object"],
    ["array", ["private payload"], "array"],
    ["binary data", Buffer.from("private payload"), "buffer"],
  ];

  it.each(invalid)(
    "discards %s and logs its type",
    (_label, payload, payloadType) => {
      const { client, write, handle } = setup();
      handle(payload);

      expect(write).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalled();
      expect(client.instance.numInputs).toBe(0);
      expect(client.instance.unusedReapEligible).toBe(true);
      expect(client.outputProtection.bytesThisInput).toBe(100);
      expect(client.controlOutputBuffer).toBe("pending completion");

      expect(logger.warn).toHaveBeenCalledOnce();
      const [warning, loggedClient] = vi.mocked(logger.warn).mock.calls[0];
      expect(loggedClient).toBe(client);
      const prefix = "Rejected malformed input: ";
      expect(warning.startsWith(prefix)).toBe(true);
      expect(warning).not.toContain("private payload");
      expect(warning).not.toContain("\n");
      expect(JSON.parse(warning.slice(prefix.length))).toEqual({
        reason: "input must be a string",
        socketId: "test-socket",
        address: "127.0.0.1",
        transport: "websocket",
        userAgent: userAgent.slice(0, 256),
        payloadType,
      });
    }
  );

  it.each(["1+1\n2+2\n", ""])("forwards text unchanged (%j)", (msg) => {
    const { client, write, handle } = setup();
    handle(msg);

    expect(write).toHaveBeenCalledExactlyOnceWith(msg, expect.any(Function));
    expect(client.instance.numInputs).toBe(1);
    expect(client.instance.unusedReapEligible).toBe(false);
    expect(client.outputProtection.bytesThisInput).toBe(0);
    expect(client.controlOutputBuffer).toBe("pending completion");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("forwards control-C and clears the completion buffer", () => {
    const { client, write, handle } = setup();
    handle("\x03");

    expect(write).toHaveBeenCalledExactlyOnceWith("\x03", expect.any(Function));
    expect(client.instance.numInputs).toBe(1);
    expect(client.controlOutputBuffer).toBe("");
    expect(client.outputProtection.bytesThisInput).toBe(100);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      "Clearing incomplete completion frame",
      client
    );
  });
});
