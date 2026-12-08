import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Socket } from "socket.io";
import { Client } from "../client";
import type { Instance, InstanceRemovalCallback } from "../instance";
import { UnusedContainerReaper } from "../unusedContainerReaper";

const fiveMinutes = 5 * 60 * 1000;

const setup = (eligible = true) => {
  const client = new Client("alice");
  const instance: Instance = {
    clientId: client.id,
    host: "127.0.0.1",
    port: 22,
    username: "m2user",
    sshKey: "",
    lastActiveTime: 0,
    numInputs: 0,
    ...(eligible ? { unusedReapEligible: true } : {}),
  };
  client.instance = instance;
  client.sockets = [{} as Socket];
  let finish: InstanceRemovalCallback;
  const remove = vi.fn((_client, _instance, done: InstanceRemovalCallback) => {
    finish = (error) => {
      if (!error) client.instance = null;
      done(error);
    };
  });
  const reaper = new UnusedContainerReaper(remove);
  const disconnect = () => {
    client.sockets.pop();
    reaper.disconnected(client);
  };
  const connect = () => {
    client.sockets.push({} as Socket);
    reaper.connected(client);
  };
  return {
    client,
    instance,
    reaper,
    disconnect,
    connect,
    remove,
    finish: (error?: Error) => finish(error),
  };
};

describe("unused Docker container cleanup", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("waits five minutes after the last socket, not the first", () => {
    const { client, instance, reaper, connect, disconnect, remove } = setup();
    reaper.readyToUse(client);
    connect();
    disconnect();
    vi.advanceTimersByTime(fiveMinutes);
    expect(remove).not.toHaveBeenCalled();

    disconnect();
    vi.advanceTimersByTime(fiveMinutes - 1);
    expect(remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(remove).toHaveBeenCalledExactlyOnceWith(
      client,
      instance,
      expect.any(Function)
    );
  });

  it("cancels on reconnect and gives another full grace period on the next disconnect", () => {
    const { client, reaper, connect, disconnect, remove } = setup();
    reaper.readyToUse(client);
    disconnect();
    vi.advanceTimersByTime(fiveMinutes - 10);
    connect();
    vi.advanceTimersByTime(fiveMinutes);
    expect(remove).not.toHaveBeenCalled();

    disconnect();
    vi.advanceTimersByTime(fiveMinutes - 1);
    expect(remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(remove).toHaveBeenCalledOnce();
  });

  it("waits for provisioning if the disconnect comes before the container is ready", () => {
    const { client, instance, reaper, disconnect, remove } = setup();
    client.instance = null;
    client.saneState = false;
    disconnect();
    vi.advanceTimersByTime(fiveMinutes);
    expect(remove).not.toHaveBeenCalled();

    client.instance = instance;
    client.saneState = true;
    reaper.readyToUse(client);
    vi.advanceTimersByTime(1);
    expect(remove).toHaveBeenCalledOnce();
  });

  it("does not reap a recovered container even when its input count is zero", () => {
    const { client, reaper, disconnect, remove } = setup(false);
    reaper.readyToUse(client);
    disconnect();
    vi.advanceTimersByTime(fiveMinutes);
    expect(remove).not.toHaveBeenCalled();
  });

  it("cancels cleanup if a private file operation starts after disconnect", () => {
    const { client, reaper, disconnect, remove } = setup();
    reaper.readyToUse(client);
    disconnect();
    vi.advanceTimersByTime(fiveMinutes - 1);
    expect(reaper.useContainer(client)).toBe(true);
    expect(client.instance.numInputs).toBe(0);
    vi.advanceTimersByTime(fiveMinutes);
    expect(remove).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "waits for pending reads and distinguishes a private file from a missing asset (%s)",
    (found) => {
      const { client, reaper, disconnect, remove } = setup();
      reaper.readyToUse(client);
      disconnect();
      const endFirst = reaper.beginRead(client);
      const endSecond = reaper.beginRead(client);
      vi.advanceTimersByTime(fiveMinutes);
      expect(remove).not.toHaveBeenCalled();
      endFirst(found);
      vi.advanceTimersByTime(1);
      expect(remove).not.toHaveBeenCalled();
      endSecond(false);
      vi.advanceTimersByTime(1);
      expect(remove).toHaveBeenCalledTimes(found ? 0 : 1);
    }
  );

  it("does not remove a replacement instance using a timer for the previous one", () => {
    const { client, instance, reaper, disconnect, remove } = setup();
    reaper.readyToUse(client);
    disconnect();
    client.instance = { ...instance };
    vi.advanceTimersByTime(fiveMinutes);
    expect(remove).not.toHaveBeenCalled();
  });

  it.each([undefined, new Error("archive failed")])(
    "blocks container access during removal and releases the reconnect after it settles (%s)",
    (error) => {
      const { client, instance, reaper, connect, disconnect, remove, finish } =
        setup();
      reaper.readyToUse(client);
      disconnect();
      vi.advanceTimersByTime(fiveMinutes);
      expect(remove).toHaveBeenCalledOnce();

      connect();
      const login = vi.fn(() => client.instance);
      reaper.afterRemoval(client, login);
      expect(login).not.toHaveBeenCalled();
      expect(reaper.useContainer(client)).toBe(false);
      expect(reaper.beginRead(client)).toBeNull();
      finish(error);
      expect(login).toHaveBeenCalledOnce();
      expect(login).toHaveReturnedWith(error ? instance : null);
      expect(reaper.useContainer(client)).toBe(true);
    }
  );
});
