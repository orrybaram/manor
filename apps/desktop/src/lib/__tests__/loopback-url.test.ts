import { describe, expect, it } from "vitest";
import { parseLoopbackUrl } from "../loopback-url";

describe("parseLoopbackUrl", () => {
  it.each([
    "http://localhost:3000/",
    "http://LOCALHOST.:3000/",
    "http://127.0.0.1:3000/",
    "http://127.9.9.9:3000/",
    "http://0.0.0.0:3000/",
    "http://0x7f.1:3000/",
    "http://2130706433:3000/",
    "http://[::]:3000/",
    "http://[0:0:0:0:0:0:0:1]:3000/",
    "http://[::ffff:127.0.0.1]:3000/",
    "http://[::ffff:0.0.0.0]:3000/",
  ])("knows %s as loopback", (url) => {
    expect(parseLoopbackUrl(url)?.port).toBe("3000");
  });

  it.each([
    "http://localhost.evil.com:3000/",
    "http://127.0.0.1.evil.com/",
    "http://[::ffff:10.0.0.1]:3000/",
    "http://128.0.0.1/",
    "ftp://localhost/",
    "localhost:3000",
  ])("leaves %s", (url) => {
    expect(parseLoopbackUrl(url)).toBeNull();
  });
});
