import type { Client } from "./client";
import type { Instance, InstanceRemovalCallback } from "./instance";

const unusedContainerGraceMs = 5 * 60 * 1000;

class UnusedContainerReaper {
  private disconnectedAt = new WeakMap<Client, number>();
  private timers = new WeakMap<Client, ReturnType<typeof setTimeout>>();
  private ready = new WeakSet<Instance>();
  private reads = new WeakMap<Instance, number>();
  private waiters = new WeakMap<Client, (() => void)[]>();

  constructor(
    private remove: (
      client: Client,
      instance: Instance,
      done: InstanceRemovalCallback
    ) => void,
    private graceMs = unusedContainerGraceMs
  ) {}

  public connected(client: Client) {
    this.disconnectedAt.delete(client);
    this.cancel(client);
  }

  public disconnected(client: Client) {
    if (client.sockets.length) return;
    this.disconnectedAt.set(client, Date.now());
    this.schedule(client);
  }

  public readyToUse(client: Client) {
    if (!client.instance?.unusedReapEligible) return;
    this.ready.add(client.instance);
    this.schedule(client);
  }

  public useContainer(client: Client): boolean {
    if (this.waiters.has(client)) return false;
    if (client.instance) client.instance.unusedReapEligible = false;
    this.cancel(client);
    return true;
  }

  public afterRemoval(client: Client, next: () => void) {
    const callbacks = this.waiters.get(client);
    if (callbacks) callbacks.push(next);
    else next();
  }

  public beginRead(client: Client): ((found: boolean) => void) | null {
    if (this.waiters.has(client)) return null;
    const instance = client.instance;
    if (!instance?.unusedReapEligible) return () => {};

    // An HTTP fallback can probe for a missing asset. Wait for the lookup,
    // but only preserve the session if it actually accessed a private file.
    this.reads.set(instance, (this.reads.get(instance) || 0) + 1);
    let finished = false;
    return (found) => {
      if (finished) return;
      finished = true;
      const remaining = this.reads.get(instance) - 1;
      if (remaining) this.reads.set(instance, remaining);
      else this.reads.delete(instance);
      if (client.instance !== instance) return;
      if (found) this.useContainer(client);
      else if (!remaining) this.schedule(client);
    };
  }

  private cancel(client: Client) {
    clearTimeout(this.timers.get(client));
    this.timers.delete(client);
  }

  private eligible(client: Client, instance: Instance | null): boolean {
    return (
      !!instance?.unusedReapEligible &&
      this.ready.has(instance) &&
      instance === client.instance &&
      instance.numInputs === 0 &&
      !instance.removalInProgress &&
      !this.reads.has(instance) &&
      client.saneState &&
      client.sockets.length === 0 &&
      !this.waiters.has(client)
    );
  }

  private schedule(client: Client) {
    this.cancel(client);
    const disconnectedAt = this.disconnectedAt.get(client);
    const instance = client.instance;
    if (disconnectedAt === undefined || !this.eligible(client, instance))
      return;

    const timer = setTimeout(() => {
      this.timers.delete(client);
      if (!this.eligible(client, instance)) return;
      const callbacks: (() => void)[] = [];
      this.waiters.set(client, callbacks);
      this.remove(client, instance, () => {
        this.waiters.delete(client);
        callbacks.forEach((next) => next());
      });
    }, Math.max(0, disconnectedAt + this.graceMs - Date.now()));
    this.timers.set(client, timer);
    timer.unref();
  }
}

export { UnusedContainerReaper };
