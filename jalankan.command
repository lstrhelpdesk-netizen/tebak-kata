#!/bin/bash
cd "$(dirname "$0")"
(sleep 1; open http://localhost:3000/gm 2>/dev/null || xdg-open http://localhost:3000/gm 2>/dev/null) &
node server.js
