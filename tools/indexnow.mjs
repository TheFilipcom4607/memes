// Tells Bing (and the other IndexNow engines: Yandex, Seznam, Naver) to recrawl
// the site, so changes land there within hours instead of whenever they next
// come round. Google doesn't use IndexNow; it reads sitemap.xml.
//
//   node tools/indexnow.mjs             submit every page
//   node tools/indexnow.mjs --dry-run   print the URLs without submitting
//
// Run it after a deploy. The key is public by design: engines check that
// https://memes.thefilip.com/<key>.txt serves it.

const host = "https://memes.thefilip.com";
const key = "18f26cd712781b579c891671c8033a49";

const urls = ["/", "/docs", "/app", "/docs.md", "/how-it-works", "/how-it-works.md", "/thefjpeg", "/thefjpeg.md"].map((path) => host + path);

if (process.argv.includes("--dry-run")) {
	console.log(urls.join("\n"));
} else {
	const res = await fetch("https://api.indexnow.org/indexnow", {
		method: "POST",
		headers: { "content-type": "application/json; charset=utf-8" },
		body: JSON.stringify({
			host: new URL(host).host,
			key,
			keyLocation: `${host}/${key}.txt`,
			urlList: urls,
		}),
	});
	console.log(`${res.status} ${res.statusText} — ${urls.length} URLs submitted`);
	if (!res.ok) process.exitCode = 1;
}
