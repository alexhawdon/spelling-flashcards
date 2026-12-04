---
name: dev-server
description: Start or restart the Spelling Flashcards dev server for phone testing over Wi-Fi. Diagnose WSL forwarding on Windows port 8081 when the preview is unreachable.
---

# Dev server

Run from the repo root in WSL. The phone uses the Windows Wi-Fi address and port 8081, which Windows forwards to WSL.

1. Find the current addresses and check the listener and forwarding rule.

   ```bash
   ip -brief -4 address show
   ss -ltnp 'sport = :8081'
   netsh.exe interface portproxy show v4tov4
   powershell.exe -NoProfile -NonInteractive -Command 'Get-NetIPConfiguration | Where-Object IPv4DefaultGateway | Select-Object InterfaceAlias,IPv4Address'
   ```

   Use the WSL `eth0` IPv4 for `WSL_IPV4` and the Windows Wi-Fi IPv4 for `WINDOWS_IPV4`. Reuse an existing Spelling Flashcards listener when possible. For a restart, check the listener's command and working directory before stopping it. If another app owns the port, report the conflict and keep its listener running.

2. Run `npm ci` if dependencies are missing. Build with `npm run build -- --emptyOutDir=false` so open tabs can finish loading their current build. After the build succeeds, start the server in a retained terminal session if the app has no listener.

   ```bash
   /usr/bin/python3 -m http.server 8081 --bind WSL_IPV4 --directory dist
   ```

3. Verify the Windows route serves the app.

   ```bash
   curl.exe -fsS --max-time 5 http://WINDOWS_IPV4:8081/ | rg -F '<title>Spelling Flashcards</title>'
   ```

   If the check fails, follow **Forwarding** below. Give the user the verified `http://WINDOWS_IPV4:8081/` link for Safari on the same Wi-Fi. Leave the server running. Keeping the same host and port preserves access to the phone's saved practice.

## Forwarding

If the Windows check fails, check the server directly with `curl -fsS --max-time 5 http://WSL_IPV4:8081/`. When WSL responds and the existing Windows rule points to an old address, update that rule from WSL. This opens a Windows administrator prompt.

```bash
powershell.exe -NoProfile -NonInteractive -Command "Start-Process -FilePath netsh.exe -Verb RunAs -Wait -ArgumentList 'interface portproxy set v4tov4 listenaddress=0.0.0.0 listenport=8081 connectaddress=WSL_IPV4 connectport=8081'"
```

Verify the target with `netsh.exe interface portproxy show v4tov4`, then repeat the Windows check. If the rule is missing or Windows still cannot reach WSL, see the forwarding and private-network firewall setup in `~/.config/fish/functions/markserv.fish`.
