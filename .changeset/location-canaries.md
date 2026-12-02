---
"@workspace/service": patch
"@workspace/web": patch
"@workspace/worker": patch
---

Weekly location canaries check that each route still honors the location; a route under 70% for two weeks pauses its engine's located runs until it recovers, and a new admin Location Canaries page shows each route's pass rate.
