# ADR-0007: A hosted MCP server with one private store per person

- Status: accepted
- Date: 2026-12-31
- Deciders: Benard Kimani

## Context

KaziScout is single-owner: one SQLite file, optionally behind one access token. People want to
use it from Claude (claude.ai, Claude Desktop, Claude Code) without installing anything, and more
than one person should be able to use one hosted copy. claude.ai custom connectors take a URL and,
optionally, OAuth; they do not send custom headers.

## Decision

- A separate entry point, `server/src/mcp-main.ts`, serves MCP over Streamable HTTP with the
  official SDK (`@modelcontextprotocol/server` and `@modelcontextprotocol/node`, v2).
- Each person gets their own in-process KaziScout app and their own SQLite file
  (`<MCP_DATA_DIR>/users/<account id>.sqlite`). Tools call the existing `/v1` routes through
  `app.inject`, the same way the terminal interface does, so no business logic is duplicated.
- Hosted sign-in is Clerk. The sign-in page verifies the Clerk session token (`verifyToken` with
  `authorizedParties` set to the site's origin) and issues a random 32-byte connector token.
  Only its SHA-256 is stored. The connector address is `/mcp/<token>`; Claude Code may instead
  send it as `Authorization: Bearer`. Issuing a new address switches off the old one.
- Without Clerk keys the server runs in local mode (sign-up by name) and refuses to listen
  beyond loopback, matching the rule for `ACCESS_TOKEN` in `main.ts`.
- Scans run in the background, at most one per person per 10 minutes, because a scan takes about
  a minute and AI clients time out sooner.

## Consequences

- Positive: people's CVs and trackers are separated at the file level; every existing route,
  rule and test applies unchanged; the web app and the CLI are untouched.
- Negative: the token travels in the URL, so it appears in reverse-proxy access logs on the host.
  Anyone who can read those logs is already root on the server and could read the SQLite files,
  so this does not widen access, but the logs must not be shipped elsewhere.
- Negative: every person scans every source separately; with many people this repeats work.
- Follow-ups: let claude.ai sign in through OAuth with Clerk as the authorization server, which
  removes the token from the URL; share scan results between people; per-person scheduled scans.

## Alternatives considered

| Option                                        | Why not now                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| One shared database with a user id everywhere | Touches every repository and query; one missed filter would leak a CV.                      |
| OAuth through Clerk for the MCP endpoint      | Right long term; the flow could not be tested end to end with claude.ai in the time we had. |
| Build it into KaziScout Cloud (Next.js)       | That project has no accounts or scanners yet (see its CONTEXT.md).                          |
