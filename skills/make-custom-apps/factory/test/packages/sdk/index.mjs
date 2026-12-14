// Reviewed, synthetic SDK. Live network calls are never required for these fixtures.
/**
 * @param {string} id
 * @param {number} limit
 */
export function getWidget(id, limit) {
  return fetch(`https://widgets.example.test/v1/widgets/${encodeURIComponent(id)}?limit=${limit}`);
}

/**
 * @param {string} name
 * @param {boolean} active
 * @param {number} count
 */
export function createWidget(name, active, count) {
  return fetch('https://widgets.example.test/v1/widgets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, active, count }),
  });
}
