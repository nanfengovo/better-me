import { z } from "zod";

function hasNoCredentials(parsed: URL): boolean {
  return !parsed.username && !parsed.password;
}

export const HttpUrlSchema = z.string().url().refine((value) => {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && hasNoCredentials(parsed);
  } catch {
    return false;
  }
}, "URL must use http: or https: without embedded credentials");

export const RemoteSourceUrlSchema = z.string().url().refine((value) => {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "file:") && hasNoCredentials(parsed);
  } catch {
    return false;
  }
}, "URL must use http:, https:, or file: without embedded credentials");
