import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildSite, pages } from "./build.mts";

const revision = "1234567890abcdef1234567890abcdef12345678";
const outputs: string[] = [];

async function build() {
  const parent = await mkdtemp(join(tmpdir(), "polso-site-"));
  outputs.push(parent);
  const output = join(parent, "dist");
  await buildSite(output, revision);
  return output;
}

afterEach(async () => {
  await Promise.all(outputs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

/** Every href and src in a page, with the tag it sits on. The canonical link names the page itself. */
function references(html: string) {
  return Array.from(html.matchAll(/<(\w+)\b[^>]*?\b(href|src)="([^"]+)"[^>]*>/g))
    .filter(([element]) => !element.includes('rel="canonical"'))
    .map(([, tag = "", , value = ""]) => ({ tag, value }));
}

it("publishes every page, and every local link and asset resolves in the output", async () => {
  const output = await build();
  const published = await readdir(output);
  for (const page of pages) {
    expect(published).toContain(page);
    const html = await readFile(join(output, page), "utf8");
    const refs = references(html).map(({ value }) => value);
    // App Store Connect links to the privacy policy and support page: every page reaches them.
    expect(refs).toEqual(
      expect.arrayContaining(["./privacy.html", "./support.html", "./impressum.html"]),
    );
    for (const ref of refs) {
      if (/^(https:|mailto:)/.test(ref)) continue;
      if (ref.startsWith("#")) {
        expect(html, `${page} links to ${ref}`).toContain(`id="${ref.slice(1)}"`);
        continue;
      }
      expect(ref, `${page} links to ${ref}`).toMatch(/^\.\/[\w.-]+$/);
      expect(published, `${page} links to ${ref}`).toContain(ref.slice(2));
    }
  }
});

it("loads nothing from other sites, as the privacy policy says", async () => {
  const output = await build();
  for (const page of pages) {
    const html = await readFile(join(output, page), "utf8");
    expect(html).not.toMatch(/<(script|style|iframe|object|embed|base)\b|http-equiv|srcset=/i);
    // Outside links and the canonical address, no tag names another site or a CSS resource.
    for (const [element] of html.matchAll(/<[a-z][^>]*>/gi)) {
      if (/^<a\b/i.test(element) || element.includes('rel="canonical"')) continue;
      expect(element, `${page} names another site`).not.toMatch(/\/\/|url\(|@import/i);
    }
    for (const { tag, value } of references(html)) {
      if (tag === "a") continue;
      expect(value, `${page} loads ${value} on <${tag}>`).toMatch(/^\.\//);
    }
  }
  expect(await readFile(join(output, "style.css"), "utf8")).not.toMatch(/url\(|@import/);
});

it("keeps every email address out of Cloudflare's email obfuscation, which adds a script", async () => {
  const output = await build();
  for (const page of pages) {
    const html = await readFile(join(output, page), "utf8");
    const outside = html.replace(/<!--email_off-->[\s\S]*?<!--\/email_off-->/g, "");
    expect(outside, `${page} has an address Cloudflare would rewrite`).not.toMatch(
      /[\w.+-]+@[\w-]+\.\w/,
    );
  }
});

it("names each page's own address as canonical", async () => {
  const output = await build();
  for (const page of pages) {
    const html = await readFile(join(output, page), "utf8");
    const path = page === "index.html" ? "/" : `/${page.replace(/\.html$/, "")}`;
    expect(html).toContain(`<link rel="canonical" href="https://polso.timweb.app${path}" />`);
  }
});

it("points links to the source at the published revision", async () => {
  const output = await build();
  const html = await readFile(join(output, "index.html"), "utf8");
  expect(html).toContain(`https://github.com/lightwork-studio/polso/tree/${revision}`);
  expect(html).toContain(
    `https://github.com/lightwork-studio/polso/blob/${revision}/apps/server/README.md`,
  );
  for (const page of pages) {
    expect(await readFile(join(output, page), "utf8")).not.toMatch(
      /github\.com\/lightwork-studio\/polso\/(tree|blob)\/main/,
    );
  }
});

it("refuses a revision that isn't a full commit SHA", async () => {
  const parent = await mkdtemp(join(tmpdir(), "polso-site-"));
  outputs.push(parent);
  await expect(buildSite(join(parent, "dist"), "abc123")).rejects.toThrow(/full source commit/);
});
