import { describe, expect, test } from "vitest";
import { SHOWING, barAfter, barText } from "../src/bar.ts";
import { BLANK, LOADING, failureOf, isLoading, loadAfter } from "../src/load.ts";

describe("a page's load", () => {
  const failure = { url: "https://nowhere.example/", description: "ERR_NAME_NOT_RESOLVED" };

  test("shows what loaded once it stops, and a failure or crash ends the load", () => {
    expect(isLoading(BLANK)).toBe(false);
    expect(loadAfter(BLANK, { _tag: "Stopped" })).toBe(BLANK);
    expect(loadAfter(LOADING, { _tag: "Stopped" })).toEqual({ _tag: "Shown" });
    const failed = loadAfter(LOADING, { _tag: "Failed", failure });
    expect(isLoading(failed)).toBe(false);
    expect(failureOf(failed)).toEqual(failure);
    // Chromium stops loading after it fails: the failure stays.
    expect(loadAfter(failed, { _tag: "Stopped" })).toBe(failed);
    const crashed = loadAfter(LOADING, { _tag: "Crashed", url: "https://a.example/" });
    expect(isLoading(crashed)).toBe(false);
    expect(failureOf(crashed)).toEqual({ url: "https://a.example/", description: "The page crashed." });
    expect(loadAfter(crashed, { _tag: "Stopped" })).toBe(crashed);
    // Loading again, it says nothing of the failure.
    expect(loadAfter(failed, { _tag: "Started" })).toBe(LOADING);
    expect(failureOf(LOADING)).toBeUndefined();
  });
});

describe("the address bar", () => {
  test("shows what was typed over the address it was typed over, until the page goes elsewhere, or it is sent or let go", () => {
    const editing = barAfter(SHOWING, { _tag: "Typed", draft: "half", url: "https://a.example/" });
    expect(barText(editing, "https://a.example/")).toBe("half");
    expect(barText(editing, "https://b.example/")).toBe("https://b.example/");
    expect(barAfter(editing, { _tag: "UrlChanged", url: "https://a.example/" })).toBe(editing);
    expect(barAfter(editing, { _tag: "UrlChanged", url: "https://b.example/" })).toBe(SHOWING);
    expect(barAfter(editing, { _tag: "Sent" })).toBe(SHOWING);
    expect(barAfter(editing, { _tag: "Cancelled" })).toBe(SHOWING);
    expect(barAfter(SHOWING, { _tag: "UrlChanged", url: "https://b.example/" })).toBe(SHOWING);
    // A new tab: typed over no address yet.
    expect(barText(barAfter(SHOWING, { _tag: "Typed", draft: "loc", url: undefined }), undefined)).toBe("loc");
    expect(barText(SHOWING, undefined)).toBe("");
  });
});
