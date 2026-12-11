# Requests

Requests let other people ask you for something without having Dashed. They open a form, fill it in, and get a reference and a private page where they can check progress. Everything runs on your own install. There is no shared server, no account and no link that works on anyone else's copy.

## How it works

1. In Settings, under Requests, turn the request form on. Dashed starts a small web server of its own, separate from the Dashed app. It listens on the desk port (4651 by default, one above the app).
2. Copy your link from Settings or from the top of the Requests page. The link has a secret part that was made on your computer.
3. Share the link. The person fills in the form and gets a reference such as REQ-0007 and a link to their status page.
4. The request appears in your Requests view. The Service Desk agent reads it, picks an agent and, where it is safe, starts work. Anything that could change something waits in Needs you. An agent started from a request uses only the MCP servers set on that agent, and without web access its browser cannot open a public page.
5. You change the status or add a note for the person. They see those on their status page.

## What the person can see

The status page shows the reference, the title, a plain status and a timeline. It never shows the email address, other requests, agent names, run ids or anything an agent wrote.

A timeline line is one of two things:

- A fixed sentence written when the status changes: "We have your request.", "Work on this has started.", "This is with the team and waiting on a decision. You do not need to do anything, and we will add a note here when there is news.", "This is done."
- A note you typed in the box "Add a note for the person who asked".

Agent text cannot reach the timeline. The store has no path that takes timeline text from an agent, so this holds even if an agent or a later change misbehaves.

The status page lists the newest line first, and so does the detail view in Requests. The person sees "Waiting on the team" where you see "Waiting on you". The Service Desk never marks a request Done. When an agent finishes, the request moves to Waiting on you so you can review the work, and only you set Done or Won't do.

## Settings

| Setting | What it does |
| --- | --- |
| Request form | Turns the listener on or off. It is off on a new install. Off means nothing is served. |
| Who can open the form | This computer only (127.0.0.1), or People on my network (0.0.0.0). |
| Port | The desk port, 1024 to 65535. It cannot be the app port or the port two above it (the interface's live reload port). |
| Public address | Only if you put the form behind your own domain. `https://`, or `http://` for localhost. |
| Your link | Copy it, or make a new one. A new link stops the old one opening the form or taking requests at once. Status pages already handed out keep working. |
| Allowed email domains | Optional, up to 20. When set, the form and the server only accept those domains. |
| Areas | What the person chooses from, 1 to 12. |
| Form title | The big line on the form. |

If a new port cannot be used (for example it is taken by another program), the form keeps running on the old one, your earlier settings are put back and Settings shows a plain sentence saying why.

Choosing People on my network makes the form reachable from other devices on your network. Your computer may ask whether Dashed can accept connections. Allow it on private networks only.

## Threat model

The listener is the only part of Dashed that is meant to be reached by people you do not know, so it is kept small and separate.

What it protects:

- **Your Dashed app.** The desk is its own `http.createServer`. It shares no cookies, no session and no `x-dashed` header with the app, and it has no route into it. The app stays on 127.0.0.1 behind its launch link.
- **Guessing the link.** The slug is 22 random base64url characters (128 bits). Any other path, or a wrong slug, gets 404 with an empty body. A new link replaces the slug: only the current one opens the form or takes a request. Dashed keeps a hash of every slug it has issued (`request-desk.issued`, readable by you only), and a status page opens under any of them, because the 128-bit status token in the address is what guards it. So does a request with a Host header that is not this computer or your public address, which blocks DNS rebinding.
- **Guessing a status page.** Each status token is 128 random bits. Only its SHA-256 is stored, and it is compared in constant time. A wrong token and a wrong ref give the same empty 404.
- **Script injection.** Everything is escaped. The pages send a strict Content Security Policy: `default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`, plus `nosniff`, `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. Fonts are served from a fixed list of files, with no outside font service.
- **Prompt injection.** The words a person types reach the Service Desk and the agents only inside a data block marked untrusted, without the name or email.
- **Floods and bots.** Bodies are capped at 32 KB with a 10 second read timeout, headers at 8 KB, idle connections close after 30 seconds and at most 256 connections are open at once. There are at most 10 submissions an hour and 60 page loads a minute per address, and across all senders together at most 60 requests an hour and 100 that nobody has read yet. Past either ceiling the form answers 429 with "The form is busy. Try again in a little while." The per-address memory holds 10,000 addresses at most. A filled hidden field, or a form sent in under 4 seconds, stores nothing and still gets a believable answer.

What it does not protect against:

- Anyone who has your link can send you a request. Treat the link like a shared address, and make a new one if it leaks. Allowed email domains narrow who can submit, but they do not prove who someone is.
- Someone with the link and a person's status link can read that person's status page. Status links are private to the person who sent the request.
- It is plain HTTP on your network. Put it behind HTTPS (below) before you share it outside a network you trust.

## Behind a proxy or your own domain

To publish the form at your own address, run a reverse proxy that terminates HTTPS and forwards to the desk port, then enter the address under Public address.

1. Leave Who can open the form on This computer only if the proxy runs on the same computer. Use People on my network only if the proxy is on another machine.
2. Point the proxy at `http://127.0.0.1:4651` (your desk port). Forward the original Host header, because the desk checks it. For example with Caddy:

   ```
   requests.example.com {
     reverse_proxy 127.0.0.1:4651
   }
   ```

   Caddy forwards the host by default. With nginx, add `proxy_set_header Host $host;`.
3. In Settings, set Public address to `https://requests.example.com` and save. Your link becomes `https://requests.example.com/r/<secret>`.
4. Only expose the `/r/` paths if you can. The desk answers 404 to everything else anyway.

One thing to know about proxies: the desk never trusts `X-Forwarded-For`, because anyone can set that header. Its rate limits use the address of the connection itself. Behind a proxy, every visitor arrives from the proxy's address, so the per-address limits are shared by everyone: one sender can use up the shared allowance of 10 submissions an hour and 60 page loads a minute for all of them. The global ceiling still holds on top of that. If you need per-visitor limits, apply them in the proxy.

## Where things are kept

- Requests are in your data folder (`dashed-app`) in `requests.json`. Reference numbers run from REQ-0001 and are never reused, even after a delete.
- The secret part of your link is in `request-desk.slug` in the same folder.
- `request-desk.issued` holds a hash of every link ever issued, so status pages sent under an older link keep opening. It is written to a temporary file and renamed, and only you can read it. If it ever cannot be read, Dashed keeps it as `request-desk.issued.bad-<time>`, logs a warning and starts a new list from the current link.
- Nothing is sent anywhere. To remove everything, delete `requests.json`, `request-desk.slug` and `request-desk.issued` while Dashed is stopped.
