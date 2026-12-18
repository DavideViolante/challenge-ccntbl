# Search benchmark

`npm run bench:search -- <N>` (in `api/`) loads N synthetic books into a throw-away database, runs typical queries with `explain('executionStats')`, then drops the database. Results on a laptop with a local Docker MongoDB (single run, warm cache; numbers are indicative):

| Books | Title prefix (4 chars), first page of 21 | Title prefix + year 1900-1950 | Author prefix | `searchBooks` first page |
| --- | --- | --- | --- | --- |
| 10,000 | 6 ms, 9 keys / 9 docs examined | 4 ms, 2 keys / 0 docs | 5 ms, 1 key / 1 doc | 4 ms |
| 100,000 | 15 ms, 116 keys / 115 docs | 3 ms, 9 keys / 7 docs | 2 ms, 12 keys / 12 docs | 9 ms |
| 1,000,000 | 7 ms, 275 keys / 275 docs | 6 ms, 76 keys / 74 docs | 3 ms, 97 keys / 97 docs | 9 ms |
| 10,000,000 | 1581 ms (first query after the load, cold cache), 2752 keys / 2752 docs | 8 ms, 735 keys / 733 docs | 217 ms, 942 keys / 942 docs | 14 ms |
| 100,000,000 | not measured, see below | | | |

Storage (measured): 1M books = 97 MB data + 243 MB indexes; 10M = 990 MB data + 3.1 GB indexes (about 260 B per document, the multikey token indexes being the bulk). Bulk load took 29 s for 1M and 1008 s for 10M.

**100M was not measured.** The requirement is 100M references, so I started the benchmark at that size, but on a 15 GB laptop the load slowed as the indexes outgrew RAM (about 9.8M documents after 12 minutes and falling), projecting to many hours. I stopped it. Extrapolating the measured sizes gives roughly 10 GB of data and 31 GB of indexes at 100M, which needs a machine with enough RAM to keep the hot part of the indexes cached (or a sharded cluster). Run `npm run bench:search -- 100000000` on such a machine to get the real numbers.

What the numbers show:
- Every plan is `IXSCAN` then `FETCH` (no `COLLSCAN`), and a multi-word or year-filtered query is cheap because the index narrows it first (8 ms at 10M).
- **The cost is not constant, though.** For a short, common prefix the keys examined grow linearly with the collection (275 at 1M, 2752 at 10M), so about 27k keys / documents at 100M. Because results are ordered by `_id` for the keyset cursor, MongoDB reads all matches of the prefix before returning the first 21. Warm, that is tens to a few hundred milliseconds (the 10M author query took 217 ms); cold, it is seconds (the 1.6 s above). Selective queries (more characters, more words, a year range) stay fast at any size.
- Keyset pagination means page 50 costs the same as page 1, whereas `skip(N)` would examine N+limit entries.
- A regex like `/^wb/i` or `/wb/` cannot use an index range (case-insensitive or unanchored), and `$text` has no prefix matching, which is why tokens are stored lower-cased and queried as `[prefix, prefix + '\uffff')` ranges.

How I would close the gap for very common prefixes at 100M: cap the work with `maxTimeMS`, keep the hot index pages in RAM, and for real relevance ranking and early termination move search to OpenSearch/Elasticsearch fed from MongoDB (the production recommendation).

The `explain` output also lists the rejected candidate plans, which is why `SORT` appears in the script's stage dump (the stage list is a regex over the whole explain, winning and rejected plans together). The data is synthetic (random words), so very common real-world prefixes such as "the" match far more keys; the limit and keyset cursor bound the cost per page, and that case is where OpenSearch would be the next step.

## Realistic benchmark (from the provided CSV)

The synthetic benchmark above uses a tiny random vocabulary, so I added `api/scripts/search-bench-csv.ts` (`cd api && npm run bench:search:csv -- 10000 100000 1000000`). It loads the real `books_sample.csv` (9,999 unique books) and grows it to the target size with similar documents: the same real titles and authors (so the word frequencies stay real, e.g. "the" appears in 37% of titles), random edition suffixes ("Second Edition", "A Novel"...) and years shifted by up to 10. Queries are derived from the data (very common, medium and rare words, multi-word, author, year range) and each is run 30 times through the real `searchBooks` service; times are the median / p95 of the first page (20 results) in ms, on a laptop with Docker MongoDB, warm cache. The `explain` figures are for the same query with `limit(21)`.

| Query | Matches at 1M | Keys examined at 10k / 100k / 1M | Median ms at 10k / 100k / 1M |
| --- | --- | --- | --- |
| common word "the" | 367,841 | 57 / 57 / 57 | 2.6 / 1.5 / 2.1 |
| "the" + years 1990-2000 | 167,098 | 86 / 86 / 86 | 2.0 / 1.4 / 1.7 |
| common author "john" | 29,603 | 296 / 447 / 447 | 2.7 / 11 / 2.0 |
| medium word "sex" | 3,500 | 35 / 350 / 3,500 | 2.1 / 2.9 / 13 |
| rare word "dunkel" | 200 | 2 / 20 / 200 | 1.3 / 1.6 / 2.2 |
| two words "decision in" | 101 | 3 / 31 / 301 | 1.1 / 1.4 / 2.4 |
| full author "Emma Donoghue" | 400 | 4 / 40 / 400 | 1.2 / 1.5 / 3.9 |
| title "decision" + author "carlo" | 101 | 3 / 31 / 301 | 1.1 / 1.3 / 3.7 |

Deep pagination (50 keyset pages of "the"): page 50 costs 1 to 3 ms at every size, the same as page 1. At 1M the data is 169 MB and the indexes 530 MB; loading 1M took 49 s.

How to read it, because the planner picks different plans by selectivity:
- **Very common words** ("the", "john"): MongoDB walks the `_id` order and stops after 21 matches. Keys examined are constant (57 / 447) regardless of collection size, since 1 in 3 documents matches.
- **Rare or specific queries** (a rare word, a full author name, two words): the token index narrows the set and the matches are sorted by `_id`. The cost is proportional to the number of matches (301 keys for 101 matches, a few ms) and stays small because the match set is small.
- **Medium-frequency words** ("sex", 0.35% of titles) are the worst case: the matches are too many to sort cheaply and too few for the `_id` walk to stop early, so keys examined grow linearly with the collection (35 / 350 / 3,500). At 1M this costs 13 ms (p95 20 ms). Extrapolating linearly to 100M gives about 350k keys, which I expect to be in the order of a second or more, and that is the query shape I would move to OpenSearch first. I did not measure 100M (see above).

The first run on each fresh page of the first deep-pagination walk shows cold-cache cost (95 ms at 1M), which later pages do not pay. The synthetic copies repeat the same words, so very real-world effects such as a long tail of different words are only approximated.
