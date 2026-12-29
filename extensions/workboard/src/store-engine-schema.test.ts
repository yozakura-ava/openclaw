import { describe, expect, it } from "vitest";
import { workboardEngineSchema } from "./store-engine-schema.js";

describe("Workboard PostgreSQL upgrade lineage", () => {
  it("introduces posted_by only at v5 and connects the v3/v4/v5 shapes", () => {
    const migrations = workboardEngineSchema.postgresMigrations!;
    const ordering = migrations.find((step) => step.version === 4)!;
    const attribution = migrations.find((step) => step.version === 5)!;
    expect(ordering.fromSchema.postgres).not.toContain('"posted_by"');
    expect(ordering.schema.postgres).not.toContain('"posted_by"');
    expect(attribution.fromSchema.postgres).toBe(ordering.schema.postgres);
    expect(attribution.schema.postgres).toBe(workboardEngineSchema.postgres);
    expect(attribution.schema.postgres).toContain('"posted_by" text COLLATE "C"');
  });
});
