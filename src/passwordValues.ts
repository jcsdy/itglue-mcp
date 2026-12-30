/**
 * Hides password values in results unless ALLOW_PASSWORD_VALUES=true.
 *
 * itglue_get_password already asks IT Glue to leave the value out, but passwords also end up in
 * other places, such as a "Wi-Fi password" field on a flexible asset. This covers fields whose name
 * says what they hold. It can't recognise a password typed into a document or a notes field.
 */
import { config } from "./config.js";

const SECRET_FIELD = /(password|passwd|passphrase|passcode|secret|pre_?shared_?key|psk)$/i;
const HIDDEN = "[hidden: password values are turned off on this server]";

export function hidePasswords(value: unknown): unknown {
  if (config.allowPasswordValues) return value;
  if (Array.isArray(value)) return value.map(hidePasswords);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      const isValue = (typeof child === "string" && child !== "") || typeof child === "number";
      return [key, isValue && SECRET_FIELD.test(key) ? HIDDEN : hidePasswords(child)];
    })
  );
}
