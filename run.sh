#!/bin/bash
# 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
# MemeX Agent 一键启动
cd "$(dirname "$0")"
exec python3 server.py "$@"
