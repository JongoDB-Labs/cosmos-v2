import { describe, it, expect } from "vitest";
import { emailText, htmlToPlainText, toCrlf } from "./email-text";

describe("htmlToPlainText", () => {
  it.each([
    ["line and block tags become line breaks", "Bob<br>CEO<div>Acme</div><p>Call me</p>", "Bob\nCEO\nAcme\nCall me"],
    ["a link with other text keeps its target", '<a href="https://x.example">site</a>', "site (https://x.example)"],
    ["a link whose text is its target is shown once", '<a href="https://x.example">https://x.example</a>', "https://x.example"],
    ["a mailto link whose text is the address is shown once", '<a href="mailto:b@x.example">b@x.example</a>', "b@x.example"],
    ["images are dropped", 'Bob <img src="https://t.example/p.gif" alt="logo">', "Bob"],
    ["entities are decoded", "Tom &amp; Jerry &lt;3 &#39;x&#39; &#x41;", "Tom & Jerry <3 'x' A"],
    ["nested tags keep their text", "<div><span style='color:red'><b>Bob</b> Smith</span></div>", "Bob Smith"],
    ["scripts and styles are dropped whole", "<style>p{}</style><script>alert(1)</script>Hi", "Hi"],
    ["blank-line runs collapse", "a<br><br><br><br>b", "a\n\nb"],
  ])("%s", (_l, html, text) => {
    expect(htmlToPlainText(html)).toBe(text);
  });

  it.each([
    ["a script split by another script", "<scr<script></script>ipt>alert(1)</script>Hi", "Hi"],
    ["a tag split by another tag", "<scr<script>ipt>Hi", "ipt>Hi"],
    ["a style split by another style", "<sty<style></style>le>p{}</style>Hi", "Hi"],
    ["a link's text with a split tag", '<a href="https://x.example"><b<i>>site</a>', ">site (https://x.example)"],
  ])("nested markup leaves no tag behind: %s", (_l, html, text) => {
    const out = htmlToPlainText(html);
    expect(out).toBe(text);
    expect(out).not.toMatch(/<[a-z/]/i);
  });
});

describe("emailText", () => {
  it("is the body exactly, then the signature after the separator", () => {
    expect(emailText("Hi <b>there</b>", "<b>Bob</b>")).toBe("Hi <b>there</b>\n\n-- \nBob");
  });
  it("is the body alone when there is no signature", () => {
    expect(emailText("Hi", "")).toBe("Hi");
  });
  it("CRLF line endings", () => {
    expect(toCrlf("a\nb\r\nc\rd")).toBe("a\r\nb\r\nc\r\nd");
  });
});
