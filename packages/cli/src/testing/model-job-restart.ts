/**
 * Run a paid 3D operation as a durable job across a restart of the engine:
 * it is submitted while the provider is still working, the engine goes away,
 * and a new one on the same state directory collects the result.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { openJobStore, type Job } from "../jobs/store.js";
import { writePolicy } from "../policy/policy.js";
import { createJobEngine } from "../runtime/engine.js";
import { jsonResponse, type FakeProviderNetwork } from "./fake-provider-network.js";

const HOST = "queue.fal.run";

export interface RestartedModelJob {
  job: Job;
  /** The job's hold on the budget at the moment its submit reached the provider. */
  reservedAtSubmit: Job["reservation"];
}

export async function runModelJobAcrossRestart(net: FakeProviderNetwork, cwd: string, operation: string, params: Record<string, unknown>, result: unknown): Promise<RestartedModelJob> {
  const stateDir = join(cwd, "state");
  mkdirSync(stateDir);
  // A job holds its estimate only against a spend limit.
  const policy = writePolicy(stateDir, { maxSpendUsd: "5.00" });
  if (!policy.ok) throw new Error(policy.failure.error);
  const options = { stateDir, concurrency: 1, pollIntervalMs: 1000 };
  let store = openJobStore(stateDir);
  let engine = createJobEngine({ store, ...options });
  let reservedAtSubmit: Job["reservation"];
  net.on("POST", HOST, /.*/, () => {
    reservedAtSubmit = store.listJobs()[0].reservation;
    return jsonResponse({ request_id: "job-1" });
  });
  net.on("GET", HOST, /\/status$/, () => jsonResponse({ status: "IN_PROGRESS" }));
  try {
    const submitted = await engine.submit({ operation, params, cwd, via: "cli" });
    if (!submitted.ok) throw new Error(submitted.failure.error);
    const { id } = submitted.job;
    await engine.idle();
    const state = store.getJob(id)?.state;
    if (state !== "waiting_external") throw new Error(`Expected the job to wait on the provider, not to be ${state}.`);
    engine.halt();
    store.close();

    net.on("GET", HOST, /\/status$/, () => jsonResponse({ status: "COMPLETED" }));
    net.on("GET", HOST, /\/requests\/[^/]+$/, () => jsonResponse(result));
    store = openJobStore(stateDir);
    engine = createJobEngine({ store, ...options });
    await engine.recover();
    for (let i = 0; i < 3; i++) {
      await engine.tick();
      await engine.idle();
    }
    return { job: store.getJob(id)!, reservedAtSubmit };
  } finally {
    engine.halt();
    store.close();
  }
}
