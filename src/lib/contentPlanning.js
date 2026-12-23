// Pure helpers for monthly content planning. All dates are "yyyy-MM-dd" strings,
// handled in UTC so results never shift with the browser's timezone.

const DAY_MS = 24 * 60 * 60 * 1000;

function toUTC(iso) {
  const [year, month, day] = iso.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

function fromUTC(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDaysISO(iso, days) {
  return fromUTC(toUTC(iso) + days * DAY_MS);
}

export function weekdayOf(iso) {
  return new Date(toUTC(iso)).getUTCDay();
}

export function monthBounds(year, month) {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const end = fromUTC(Date.UTC(year, month, 0));
  return { start, end };
}

// Fixed-date Indian holidays only. Moving festivals (Onam, Vishu, Eid, Diwali…)
// are entered by hand because their dates change every year.
export const FIXED_INDIAN_HOLIDAYS = [
  { month: 1, day: 1, name: "New Year's Day" },
  { month: 1, day: 26, name: "Republic Day" },
  { month: 8, day: 15, name: "Independence Day" },
  { month: 10, day: 2, name: "Gandhi Jayanti" },
  { month: 12, day: 25, name: "Christmas" },
];

export function fixedHolidaysForMonth(year, month) {
  return FIXED_INDIAN_HOLIDAYS
    .filter((holiday) => holiday.month === month)
    .map((holiday) => ({
      date: `${year}-${String(month).padStart(2, "0")}-${String(holiday.day).padStart(2, "0")}`,
      name: holiday.name,
      fixed: true,
    }));
}

/** Read a plan's structured important dates; old free-text values are returned separately. */
export function readImportantDates(plan) {
  const list = Array.isArray(plan?.important_dates_list)
    ? plan.important_dates_list.filter((item) => item && /^\d{4}-\d{2}-\d{2}$/.test(item.date || "") && item.name)
    : [];
  const legacyText = typeof plan?.important_dates_json === "string" ? plan.important_dates_json.trim() : "";
  return { list, legacyText };
}

/** Platforms a post covers: its main platform plus any "Also publish on" platforms. */
export function postPlatforms(post) {
  const extra = Array.isArray(post?.also_publish_on) ? post.also_publish_on : [];
  return [...new Set([post?.platform, ...extra].filter(Boolean))];
}

/**
 * Count posts per platform. A cross-posted post counts once for each platform it
 * covers, but only once towards the overall content target (`total`).
 */
export function countDeliverables(posts = []) {
  const byPlatform = {};
  for (const post of posts) {
    for (const platform of postPlatforms(post)) byPlatform[platform] = (byPlatform[platform] || 0) + 1;
  }
  return { total: posts.length, byPlatform };
}

/** How many posts each platform still needs to reach its target. */
export function missingByPlatform(platformTargets = {}, existingPosts = []) {
  const { byPlatform } = countDeliverables(existingPosts);
  const missing = {};
  for (const [platform, rawTarget] of Object.entries(platformTargets)) {
    const target = Number(rawTarget) || 0;
    const gap = target - (byPlatform[platform] || 0);
    if (gap > 0) missing[platform] = gap;
  }
  return missing;
}

/** Days of the month on the chosen weekdays that are after `today`. */
export function availableDates({ year, month, weekdays, today }) {
  const { start, end } = monthBounds(year, month);
  const days = [];
  for (let iso = start; iso <= end; iso = addDaysISO(iso, 1)) {
    if (iso <= today) continue;
    if (weekdays.includes(weekdayOf(iso))) days.push(iso);
  }
  return days;
}

/** Spread `count` items evenly over `dates`, several per day only when needed. */
export function spreadDates(count, dates) {
  if (count <= 0 || !dates.length) return [];
  const result = [];
  if (count <= dates.length) {
    for (let index = 0; index < count; index += 1) {
      result.push(dates[Math.floor(((index + 0.5) * dates.length) / count)]);
    }
    return result;
  }
  for (let day = 0; day < dates.length; day += 1) {
    const perDay = Math.floor(((day + 1) * count) / dates.length) - Math.floor((day * count) / dates.length);
    for (let n = 0; n < perDay; n += 1) result.push(dates[day]);
  }
  return result;
}

/** Interleave platforms so each one is spread through the month instead of grouped. */
export function mixPlatforms(counts, order = Object.keys(counts)) {
  const slots = [];
  order.forEach((platform, platformIndex) => {
    const count = counts[platform] || 0;
    for (let n = 0; n < count; n += 1) slots.push({ platform, position: (n + 0.5) / count, platformIndex });
  });
  slots.sort((a, b) => a.position - b.position || a.platformIndex - b.platformIndex);
  return slots.map((slot) => slot.platform);
}

const DEFAULT_FORMAT = {
  instagram_reel: "Reel",
  youtube: "Short video",
  tiktok: "Short video",
  whatsapp_status: "Story",
};

export function defaultFormatFor(platform) {
  return DEFAULT_FORMAT[platform] || "Single image";
}

function deadline(publishDate, daysBefore, today) {
  if (!Number.isInteger(daysBefore) || daysBefore < 0) return "";
  const date = addDaysISO(publishDate, -daysBefore);
  return date < today ? today : date;
}

/**
 * Build the preview rows for the missing posts of one client's month.
 * Returns { rows, missing, error }. Nothing here touches the database.
 */
export function buildGenerationPreview({
  year,
  month,
  platformTargets,
  existingPosts = [],
  weekdays,
  today,
  platformLabels = {},
  importantDates = [],
}) {
  const missing = missingByPlatform(platformTargets, existingPosts);
  const total = Object.values(missing).reduce((sum, value) => sum + value, 0);
  if (!total) return { rows: [], missing, error: "" };
  const dates = availableDates({ year, month, weekdays, today });
  if (!dates.length) {
    return { rows: [], missing, error: "No future dates in this month match the chosen weekdays." };
  }
  const order = Object.keys(platformTargets).filter((platform) => missing[platform]);
  const platforms = mixPlatforms(missing, order);
  const publishDates = spreadDates(platforms.length, dates);
  const existingCount = countDeliverables(existingPosts).byPlatform;
  const numbering = {};
  const importantByDate = Object.fromEntries(importantDates.map((item) => [item.date, item.name]));
  const rows = platforms.map((platform, index) => {
    numbering[platform] = (numbering[platform] || existingCount[platform] || 0) + 1;
    const date = publishDates[index];
    return {
      key: `${platform}-${numbering[platform]}`,
      publish_date: date,
      platform,
      content_format: defaultFormatFor(platform),
      title: `${platformLabels[platform] || platform} ${numbering[platform]}`,
      important_date: importantByDate[date] || "",
    };
  });
  return { rows, missing, error: "" };
}

/** Turn a preview row into a SocialPost payload. */
export function rowToPost(row, { clientId, time, timezone, creativeDaysBefore, approvalDaysBefore, copywriter, designer, accountManager, batchId, batchCreatedAt, today, createdBy }) {
  return {
    title: row.title.trim(),
    caption: "",
    client_id: clientId,
    platform: row.platform,
    content_format: row.content_format || undefined,
    publish_date: row.publish_date,
    publish_time: time || undefined,
    timezone: timezone || undefined,
    creative_deadline: deadline(row.publish_date, creativeDaysBefore, today) || undefined,
    approval_deadline: deadline(row.publish_date, approvalDaysBefore, today) || undefined,
    assigned_to: copywriter || undefined,
    assigned_copywriter: copywriter || undefined,
    assigned_designer: designer || undefined,
    account_manager: accountManager || undefined,
    workflow_stage: "planned",
    status: "draft",
    batch_id: batchId,
    batch_created_at: batchCreatedAt,
    created_by: createdBy,
  };
}

/** A generated post nobody has edited, moved, given media or moved past "planned". */
export function isUntouchedGeneratedPost(post, mediaCount = 0) {
  return Boolean(post?.batch_id)
    && !post.updated_date
    && (post.workflow_stage || "planned") === "planned"
    && mediaCount === 0;
}

/** The most recently generated batch among `posts`, if any. */
export function latestBatchId(posts = []) {
  let latest = null;
  for (const post of posts) {
    if (!post.batch_id) continue;
    if (!latest || (post.batch_created_at || "") > (latest.batch_created_at || "")) latest = post;
  }
  return latest?.batch_id || null;
}
