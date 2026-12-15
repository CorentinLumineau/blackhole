Closes #31

## Root-Cause Decision Record

Retry-After was parsed as seconds only; HTTP dates fell through. Alternative: a date library; rejected as one parse.
