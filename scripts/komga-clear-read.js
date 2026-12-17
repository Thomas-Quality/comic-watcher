#!/usr/bin/env node
'use strict';

/*
 * Remove books you have already read from your Komga read lists.
 *
 * "Read" means Komga marks the book as completed for the user this script
 * logs in as. Only the read lists change: books and read progress are kept.
 *
 * Usage:
 *   KOMGA_URL=http://localhost:25600 KOMGA_API_KEY=... node scripts/komga-clear-read.js
 *   KOMGA_URL=... KOMGA_USER=me@example.com KOMGA_PASSWORD=... node scripts/komga-clear-read.js
 *
 * Options:
 *   --apply           Make the changes. Without this flag it is a dry run.
 *   --list "<name>"   Only process the read list with this name (repeatable).
 *   --delete-empty    Delete read lists in which every book is read.
 *                     Komga does not allow empty read lists, so by default
 *                     such lists are left unchanged and reported.
 *
 * Editing read lists needs a Komga admin account. Requires Node 18 or newer.
 */

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const deleteEmpty = args.includes('--delete-empty');
const onlyLists = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--list' && args[i + 1]) onlyLists.push(args[++i]);
}

const baseUrl = (process.env.KOMGA_URL || '').replace(/\/+$/, '');
if (!baseUrl) fail('Set KOMGA_URL, for example http://localhost:25600');

const headers = { Accept: 'application/json' };
if (process.env.KOMGA_API_KEY) {
  headers['X-API-Key'] = process.env.KOMGA_API_KEY;
} else if (process.env.KOMGA_USER && process.env.KOMGA_PASSWORD) {
  const token = Buffer.from(`${process.env.KOMGA_USER}:${process.env.KOMGA_PASSWORD}`).toString('base64');
  headers.Authorization = `Basic ${token}`;
} else {
  fail('Set KOMGA_API_KEY, or KOMGA_USER and KOMGA_PASSWORD');
}

function fail(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

async function api(method, path, body) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`${method} ${path} failed: ${res.status} ${res.statusText} ${text}`.trim());
  }
  if (res.status === 204) return null;
  const type = res.headers.get('content-type') || '';
  return type.includes('json') ? res.json() : null;
}

function bookLabel(book) {
  const meta = book.metadata || {};
  const prefix = [book.seriesTitle, meta.number && `#${meta.number}`].filter(Boolean).join(' ');
  const title = meta.title || book.name || book.id;
  return prefix ? `${prefix} - ${title}` : title;
}

async function main() {
  console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will change. Add --apply to make the changes.\n');

  const page = await api('GET', '/api/v1/readlists?unpaged=true');
  let lists = page.content || [];
  if (onlyLists.length) {
    lists = lists.filter(l => onlyLists.includes(l.name));
    const missing = onlyLists.filter(n => !lists.some(l => l.name === n));
    if (missing.length) console.warn(`Not found: ${missing.join(', ')}\n`);
  }
  if (!lists.length) {
    console.log('No read lists to process.');
    return;
  }

  let totalRemoved = 0;
  let changedLists = 0;

  for (const list of lists) {
    const booksPage = await api('GET', `/api/v1/readlists/${list.id}/books?unpaged=true`);
    const books = booksPage.content || [];
    const readBooks = books.filter(b => b.readProgress && b.readProgress.completed);
    const readIds = new Set(readBooks.map(b => b.id));
    const remaining = list.bookIds.filter(id => !readIds.has(id));

    if (!readBooks.length) {
      console.log(`"${list.name}": no read books (${list.bookIds.length} books)`);
      continue;
    }

    console.log(`"${list.name}": ${readBooks.length} of ${list.bookIds.length} books read`);
    readBooks.forEach(b => console.log(`    - ${bookLabel(b)}`));

    if (!remaining.length) {
      if (deleteEmpty) {
        console.log('    -> every book is read: deleting the list');
        if (apply) await api('DELETE', `/api/v1/readlists/${list.id}`);
        totalRemoved += readBooks.length;
        changedLists++;
      } else {
        console.log('    -> every book is read: left unchanged (Komga does not allow empty lists; use --delete-empty)');
      }
      continue;
    }

    console.log(`    -> ${remaining.length} books will remain`);
    if (apply) await api('PATCH', `/api/v1/readlists/${list.id}`, { bookIds: remaining });
    totalRemoved += readBooks.length;
    changedLists++;
  }

  const verb = apply ? 'Removed' : 'Would remove';
  console.log(`\n${verb} ${totalRemoved} read books from ${changedLists} read lists.`);
}

main().catch(err => fail(err.message));
