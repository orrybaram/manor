import { describe, expect, it } from "vitest";
import { repoWebLabel, repoWebUrl } from "./repo-web-url";

describe("repoWebUrl", () => {
  it.each([
    ["git@github.com:acme/app.git", "https://github.com/acme/app"],
    ["github.com:acme/app", "https://github.com/acme/app"],
    ["ssh://git@github.com/acme/app.git", "https://github.com/acme/app"],
    ["ssh://git@gitlab.example.com:2222/team/sub/app.git", "https://gitlab.example.com/team/sub/app"],
    ["https://github.com/acme/app.git", "https://github.com/acme/app"],
    ["https://user:token@github.com/acme/app.git/", "https://github.com/acme/app"],
    ["git://github.com/acme/app", "https://github.com/acme/app"],
  ])("maps %s to its web page", (remote, web) => {
    expect(repoWebUrl(remote)).toBe(web);
  });

  it.each(["", "/srv/git/app.git", "file:///srv/git/app.git", "../app", "https://github.com/"])(
    "has no web page for %j",
    (remote) => {
      expect(repoWebUrl(remote)).toBeNull();
    },
  );
});

describe("repoWebLabel", () => {
  it("names GitHub only for github.com", () => {
    expect(repoWebLabel("https://github.com/acme/app")).toBe("Open on GitHub");
    expect(repoWebLabel("https://gitlab.com/acme/app")).toBe("Open Repository");
  });
});
