// Where a connection's key and its headers' values were given for (READINGS R-53): its provider, and
// its address's origin and path, or none for the provider's own address; and after them, where its
// provider's key setup asks settings beside the key that its address does not hold, those the
// connection gives, since each is handed on with the key and may change where or how it goes. The
// model layer keeps each one's place beside it with the secrets, and sends it only there; a host that
// writes keys for the layer (a migration carrying keys over) writes their places in this same form. It
// reads only what it is given, so a host may import it from RPH's helpers.

/**
 * A connection's place, as the secrets keep it beside its key and headers' values (`SecretsDoc.places`),
 * and as a switch for the connection names it (`target`). `asked` are the names of the settings its
 * provider's key setup asks beside the key that `baseUrl` does not hold; of `settings`, those are part
 * of the place, and no other.
 */
export function placeOf(provider: string, baseUrl: string | null | undefined, asked: readonly string[] = [], settings: Readonly<Record<string, string>> = {}): string {
  const beside = Object.keys(settings)
    .filter((name) => asked.includes(name))
    .sort();
  const place: unknown[] = [provider, addressOf(baseUrl)];
  if (beside.length > 0) place.push(Object.fromEntries(beside.map((name) => [name, settings[name]])));
  return JSON.stringify(place);
}

/** An address's origin and path, null for none. */
function addressOf(baseUrl: string | null | undefined): string | null {
  const address = baseUrl?.trim() ?? "";
  if (address === "") return null;
  try {
    const url = new URL(address);
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    // What isn't an address is a place of its own: an address it becomes is another.
    return address;
  }
}
