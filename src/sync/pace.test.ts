import { ResponseError } from "rmapi-js";
import { describe, expect, it } from "vitest";
import { RESUME_WAITS_MS, resumeAfterRateLimits } from "./pace.js";

const tooMany = () => new ResponseError(429, "Too Many Requests", "failed reMarkable request");
const noWait = () => Promise.resolve();

describe("resumeAfterRateLimits", () => {
  it("waits and reruns the pass after a rate limit", async () => {
    let runs = 0;
    const waits: number[] = [];
    const result = await resumeAfterRateLimits(
      () => (++runs === 1 ? Promise.reject(tooMany()) : Promise.resolve("done")),
      (ms) => waits.push(ms),
      noWait,
    );
    expect(result).toBe("done");
    expect(runs).toBe(2);
    expect(waits).toEqual([RESUME_WAITS_MS[0]]);
  });

  it("gives up after the last wait", async () => {
    let runs = 0;
    const pass = () => {
      runs++;
      return Promise.reject(tooMany());
    };
    await expect(resumeAfterRateLimits(pass, () => undefined, noWait)).rejects.toBeInstanceOf(ResponseError);
    expect(runs).toBe(RESUME_WAITS_MS.length + 1);
  });

  it("does not retry other errors", async () => {
    let runs = 0;
    const pass = () => {
      runs++;
      return Promise.reject(new Error("offline"));
    };
    await expect(resumeAfterRateLimits(pass, () => undefined, noWait)).rejects.toThrow("offline");
    expect(runs).toBe(1);
  });
});
