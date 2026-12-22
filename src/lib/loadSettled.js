/**
 * Run several independent loads so one failure doesn't blank the page.
 *
 * @param {Record<string, { label: string, load: () => Promise<unknown> }>} loaders
 * @returns {Promise<{ values: Record<string, unknown>, failed: string[] }>}
 *   `values` holds only the loads that succeeded (keyed like `loaders`);
 *   `failed` lists the labels of the ones that did not.
 */
export async function loadSettled(loaders) {
  const entries = Object.entries(loaders);
  const results = await Promise.allSettled(entries.map(([, { load }]) => load()));
  const values = {};
  const failed = [];
  results.forEach((result, index) => {
    const [key, { label }] = entries[index];
    if (result.status === "fulfilled") {
      values[key] = result.value;
    } else {
      failed.push(label);
      console.error(`${label} failed to load:`, result.reason);
    }
  });
  return { values, failed };
}
