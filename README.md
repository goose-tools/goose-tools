# goose-tools

Check your site for search, AI answers and security. From the terminal, or from your AI agent.

The check finds what keeps search engines and AI answers out: crawlers refused in robots.txt (ChatGPT, Claude,
Perplexity, Bing, Google), a noindex, a page that is empty until JavaScript runs, a missing sitemap. It also finds
missing security headers and secret keys in the page's JavaScript. Each finding comes with the fix for your stack.

## Check a page

```
npx @goosetools/goose-tools check yourproduct.dev
npx @goosetools/goose-tools check yourproduct.dev --json
```

The exit code is 1 when anything is urgent, so you can run it after a deploy.

## Let your AI agent check it

Claude Code:

```
claude mcp add goose-tools -- npx -y @goosetools/goose-tools mcp
```

Cursor, in `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "goose-tools": {
      "command": "npx",
      "args": ["-y", "@goosetools/goose-tools", "mcp"]
    }
  }
}
```

Chat apps, as a remote MCP server (nothing to install):

```
https://goosetools.app/mcp
```

Then ask: "Check yourproduct.dev and fix anything urgent." The agent gets each finding with its fix, edits your code,
and checks again after you deploy.

The server has one tool, `check_site`. It is read-only.

## Add the dashboard to your site

A private dashboard at `/_gt/` shows your visits, where they come from and how fast your pages load for real
visitors. No cookies for visitors and no visitor IDs. The data stays in your site.

```
npm install @goosetools/goose-tools
npx goose-tools setup
```

Setup shows each change before it writes it. On Next.js (App Router), it adds one route file and the script tag. On
Express and other Node servers, it writes the steps to GOOSE-TOOLS-SETUP.md for your coding agent.

Then deploy your site. Open `/_gt/` on the live site and enter the setup code. Pick a password and add your
authenticator app.

- The data goes in a SQLite file on your server, or in your own Postgres database on hosts with no persistent
  disk, such as Vercel. See where it runs below.
- If your site has Next.js middleware (called proxy in Next.js 16), leave `/_gt/` out of its matcher.

Lost your password, or the data file? Run `npx goose-tools setup --new-code` and deploy. Sign in at `/_gt/` with the
new code. It replaces your password and two-factor sign-in.

### Where it runs

**On a server with a disk.** The data is a SQLite file, `.goose-tools/data.sqlite`, on a persistent local disk.
Network file shares don't work. This covers your own server or VPS (AWS EC2 and Lightsail, Azure
Virtual Machines, Google Compute Engine, DigitalOcean Droplets, Hetzner and others), Docker with a volume, Render
with a persistent disk, Railway with a volume, and Fly.io with a volume on one machine. If your site runs on several
servers, each keeps its own file, so run one instance for full totals.

**On Vercel, with your own Postgres database.** Add a database such as Supabase or Neon from your project's Storage
tab, then run setup. Setup finds your Postgres client and writes the route.
- The data stays in your database, in its own `goose_tools` tables with row level security on, so Supabase's public
  key can't read them.
- Give each site its own database, since two sites on one database share one sign-in. To keep Goose Tools apart from
  your app's data, set `GOOSE_TOOLS_DATABASE_URL`, which the route uses first.
- Counting stops at 10,000 views a day and starts again at midnight UTC, so a free hosting plan isn't used up. You
  can change the limit (`dailyLimit`) in the route file.

**Planned**
- Setup for other hosts with no persistent disk: AWS Lambda, Amplify and App Runner, Google Cloud Run and App Engine,
  Azure App Service, Heroku and DigitalOcean App Platform.
- The Cloudflare plugin, for Cloudflare Workers.

### Pro

Open Pro in the dashboard and enter your license key to enable Pro features. The same license covers your WordPress
sites and your other sites, up to your plan's number of sites. Plans start at $79 a year, with 14 days free:
https://goosetools.app/pricing/.

- 2 years of history. The period choice adds 2 years. Free keeps 6 months. History is kept if Pro ends.
- The key and your site's address go to the Goose Tools license server when you enable Pro, and the license is
  checked twice a day after that. No visitor data is sent.

## What it reads

Only public files, the same ones any browser can get: the page, robots.txt, sitemap.xml, llms.txt and the page's
own scripts (only to look for secret keys). The check runs on your machine. Nothing is sent to goosetools.app.
Requests name the check in their User-Agent (`GooseToolsCheck/1.0`). It never poses as a crawler.

It reads public addresses only. localhost and private networks are refused.

No install scripts. No dependencies. Node.js 22.13 or later.

The same check runs free at [goosetools.app/check](https://goosetools.app/check).
