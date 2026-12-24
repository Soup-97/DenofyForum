# Speed with one million posts

Measured in December 2026 with `node tools/measure.ts <folder>`, which fills a new database and times every page. 1,000,000 posts in 80,089 topics by 50,000 members, 25 forums, the longest topic with 91,913 replies, database 1.5 GB. One process with Node 22.24 on one virtual core of an Intel Xeon at 2.1 GHz.

Time on the server until the page is complete, median of up to seven calls. "Before" is the state of version 0.8.

| Page | Guest | Member | Administrator | Guest, before |
| --- | ---: | ---: | ---: | ---: |
| First page | 8.3 ms | 7.0 ms | 7.4 ms | 193 ms |
| Forum | 15 ms | 14 ms | 15 ms |  |
| Forum, page 200 | 25 ms | 25 ms | 25 ms |  |
| Topic | 3.2 ms | 3.1 ms | 3.2 ms |  |
| Longest topic | 6.3 ms | 15 ms | 13 ms | 117 ms |
| Longest topic, last page | 9.5 ms | 15 ms | 12 ms | 326 ms |
| Latest | 14 ms | 44 ms | 45 ms | 251 ms |
| Members | 14 ms | 14 ms | 15 ms |  |
| Profile | 58 ms | 57 ms | 57 ms |  |
| Search, rare word | 7.1 ms | 7.1 ms | 7.3 ms |  |
| Search, common word | 117 ms | 116 ms | 117 ms | 2558 ms |
| Search, two common words | 161 ms | 161 ms | 159 ms | 2303 ms |
| Search, common word, newest | 57 ms | 56 ms | 57 ms | 2275 ms |
| Search, all filters | 316 ms | 325 ms | 316 ms | 1667 ms |
| Search, author only | 27 ms | 29 ms | 29 ms | 58 ms |

The statistics for administrators, measured later on a busier machine: 0.1 seconds for 30 days, 0.4 seconds for 12 months. The result for a long period is kept for ten minutes.

## What to know

- **Artificial texts.** They are made of random syllables. In the measurement the "common word" is in nine of ten posts, which is worse than in real forums. Real texts are longer.
- **One request at a time.** This is not a test with many visitors at once.
- **Very common words** are cut off: the newest 10,000 matches are sorted and counted, and the page says so. Words of one or two letters are only found as whole words.
- **The first call** after a start can take longer, here up to 0.1 seconds, because the database is read from the disk.
- The measurement was taken before the latest change of the design. That change adds no query to these pages apart from the pictures and texts of the news tiles.
