# Engine limits

The Engine answers a request to its end: closing the connection does not stop an analysis. Two rules keep it bounded.

- An analysis that outlives its time is ended by starting the Engine afresh before the next job runs, and the same
  revision is tried again after five minutes, then ten, up to six hours. An Engine lost in the middle of one counts the same.
- The monitor measures the memory its Engine holds, swapped-out pages included, on each health check. Above a quarter
  of the computer's memory (2 to 6 GB) the Engine is started afresh.

Project state is on disk, so a fresh Engine continues where the last one was; only cached code maps are read again.

License: this module is distributed under the GrantTap Commercial Source License
in the repository-root `LICENSE` file.
