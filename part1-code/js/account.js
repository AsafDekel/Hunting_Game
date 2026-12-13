// Phone number → stable account id. The number itself is not stored (only its hash and last 4 digits).

/** Normalises an Israeli or international number to digits with country code, or null if invalid. */
export function normalizePhone(input) {
  let d = String(input || "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0")) d = "972" + d.slice(1); // local Israeli number
  d = d.replace(/\D/g, "");
  return d.length >= 10 && d.length <= 15 ? d : null;
}

export async function playerIdForPhone(phone) {
  const bytes = new TextEncoder().encode("facetag:" + phone);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return "p_" + [...new Uint8Array(hash)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
}
