// Reviewed sample source. The factory reads this as text.
export function readStatus() {
  return fetch('https://status.example.test/v2/info');
}
