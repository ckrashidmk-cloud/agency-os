import { describe, expect, it } from "vitest";
import {
  availableDates,
  buildGenerationPreview,
  countDeliverables,
  fixedHolidaysForMonth,
  isUntouchedGeneratedPost,
  latestBatchId,
  missingByPlatform,
  mixPlatforms,
  readImportantDates,
  rowToPost,
  spreadDates,
} from "./contentPlanning";
import { matches } from "./dataClient";

const MON_WED_FRI = [1, 3, 5];

describe("date spreading", () => {
  it("spreads fewer posts than days evenly across the month", () => {
    const dates = availableDates({ year: 2027, month: 1, weekdays: MON_WED_FRI, today: "2026-12-31" });
    expect(dates).toHaveLength(13);
    const spread = spreadDates(4, dates);
    expect(spread).toEqual(["2027-01-04", "2027-01-11", "2027-01-20", "2027-01-27"]);
    expect(new Set(spread).size).toBe(4);
  });

  it("puts several posts on one day only when there are more posts than days", () => {
    const spread = spreadDates(5, ["2027-01-04", "2027-01-06"]);
    expect(spread).toHaveLength(5);
    const perDay = spread.reduce((map, date) => ({ ...map, [date]: (map[date] || 0) + 1 }), {});
    expect(Math.abs(perDay["2027-01-04"] - perDay["2027-01-06"])).toBeLessThanOrEqual(1);
  });

  it("only uses the chosen weekdays", () => {
    const dates = availableDates({ year: 2027, month: 2, weekdays: [2], today: "2026-12-31" });
    expect(dates).toEqual(["2027-02-02", "2027-02-09", "2027-02-16", "2027-02-23"]);
  });

  it("mixes platforms instead of grouping them", () => {
    const order = mixPlatforms({ instagram_post: 2, facebook: 2 });
    expect(order).toEqual(["instagram_post", "facebook", "instagram_post", "facebook"]);
    const uneven = mixPlatforms({ instagram_post: 4, instagram_reel: 2 });
    expect(uneven.slice(0, 3)).not.toEqual(["instagram_post", "instagram_post", "instagram_post"]);
  });
});

describe("past dates", () => {
  it("never returns today or earlier", () => {
    const dates = availableDates({ year: 2026, month: 12, weekdays: [0, 1, 2, 3, 4, 5, 6], today: "2026-12-23" });
    expect(dates[0]).toBe("2026-12-24");
    expect(dates.every((date) => date > "2026-12-23")).toBe(true);
  });

  it("reports an error when the whole month is in the past", () => {
    const preview = buildGenerationPreview({
      year: 2026, month: 11, platformTargets: { facebook: 3 }, weekdays: MON_WED_FRI, today: "2026-12-23",
    });
    expect(preview.rows).toEqual([]);
    expect(preview.error).toMatch(/No future dates/);
  });

  it("does not put deadlines in the past", () => {
    const post = rowToPost(
      { title: "Facebook 1", platform: "facebook", publish_date: "2026-12-24" },
      { clientId: "c1", creativeDaysBefore: 5, approvalDaysBefore: 2, batchId: "b1", batchCreatedAt: "x", today: "2026-12-23" },
    );
    expect(post.creative_deadline).toBe("2026-12-23");
    expect(post.approval_deadline).toBe("2026-12-23");
    expect(post.workflow_stage).toBe("planned");
    expect(post.batch_id).toBe("b1");
  });
});

describe("no duplicates on a second run", () => {
  const base = {
    year: 2027,
    month: 1,
    platformTargets: { instagram_reel: 4, facebook: 2 },
    weekdays: MON_WED_FRI,
    today: "2026-12-31",
    platformLabels: { instagram_reel: "Instagram Reel", facebook: "Facebook" },
  };

  it("creates nothing the second time", () => {
    const first = buildGenerationPreview({ ...base, existingPosts: [] });
    expect(first.rows).toHaveLength(6);
    const saved = first.rows.map((row) => ({ platform: row.platform, publish_date: row.publish_date }));
    const second = buildGenerationPreview({ ...base, existingPosts: saved });
    expect(second.rows).toEqual([]);
    expect(second.missing).toEqual({});
  });

  it("creates only the missing posts when some already exist", () => {
    const existing = [{ platform: "instagram_reel" }, { platform: "instagram_reel" }, { platform: "facebook" }];
    const preview = buildGenerationPreview({ ...base, existingPosts: existing });
    expect(preview.missing).toEqual({ instagram_reel: 2, facebook: 1 });
    expect(preview.rows).toHaveLength(3);
    expect(preview.rows.map((row) => row.title)).toContain("Instagram Reel 3");
  });

  it("flags rows that land on an important date", () => {
    const preview = buildGenerationPreview({
      ...base, platformTargets: { facebook: 1 }, weekdays: [3], importantDates: [{ date: "2027-01-20", name: "Founders Day" }],
    });
    expect(preview.rows[0].publish_date).toBe("2027-01-20");
    expect(preview.rows[0].important_date).toBe("Founders Day");
  });
});

describe("cross-post counting", () => {
  const posts = [
    { platform: "instagram_post", also_publish_on: ["facebook", "linkedin"] },
    { platform: "facebook" },
    { platform: "instagram_post", also_publish_on: ["instagram_post"] },
  ];

  it("counts a cross-post once towards the content target", () => {
    expect(countDeliverables(posts).total).toBe(3);
  });

  it("counts a cross-post for every platform it covers", () => {
    expect(countDeliverables(posts).byPlatform).toEqual({ instagram_post: 2, facebook: 2, linkedin: 1 });
  });

  it("cross-posts reduce what still has to be generated", () => {
    expect(missingByPlatform({ facebook: 3, linkedin: 1, instagram_post: 2 }, posts)).toEqual({ facebook: 1 });
  });
});

describe("batches and important dates", () => {
  it("treats edited, progressed or media-bearing posts as touched", () => {
    expect(isUntouchedGeneratedPost({ batch_id: "b", workflow_stage: "planned" })).toBe(true);
    expect(isUntouchedGeneratedPost({ batch_id: "b", workflow_stage: "planned", updated_date: "2027-01-02" })).toBe(false);
    expect(isUntouchedGeneratedPost({ batch_id: "b", workflow_stage: "writing" })).toBe(false);
    expect(isUntouchedGeneratedPost({ batch_id: "b", workflow_stage: "planned" }, 1)).toBe(false);
    expect(isUntouchedGeneratedPost({ workflow_stage: "planned" })).toBe(false);
  });

  it("finds the latest batch", () => {
    expect(latestBatchId([
      { batch_id: "old", batch_created_at: "2026-12-01T00:00:00Z" },
      { batch_id: "new", batch_created_at: "2026-12-20T00:00:00Z" },
      { title: "manual" },
    ])).toBe("new");
  });

  it("includes fixed Indian holidays only", () => {
    expect(fixedHolidaysForMonth(2027, 8)).toEqual([{ date: "2027-08-15", name: "Independence Day", fixed: true }]);
    expect(fixedHolidaysForMonth(2027, 9)).toEqual([]);
  });

  it("keeps old free-text important dates readable", () => {
    expect(readImportantDates({ important_dates_json: "Onam week – check with client" })).toEqual({
      list: [], legacyText: "Onam week – check with client",
    });
  });
});

describe("dataClient filter operators", () => {
  it("supports $gte, $lte and $ne", () => {
    const post = { publish_date: "2027-01-10", is_template: false };
    expect(matches(post, { publish_date: { $gte: "2027-01-01", $lte: "2027-01-31" } })).toBe(true);
    expect(matches(post, { publish_date: { $gte: "2027-02-01" } })).toBe(false);
    expect(matches(post, { is_template: { $ne: true } })).toBe(true);
    expect(matches({}, { is_template: { $ne: true } })).toBe(true);
    expect(matches({ is_template: true }, { is_template: { $ne: true } })).toBe(false);
    expect(matches({}, { publish_date: { $gte: "2027-01-01" } })).toBe(false);
  });
});
