@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
if not defined P5_BOTS_TASK_NODE set "P5_BOTS_TASK_NODE=node"
"%P5_BOTS_TASK_NODE%" "%~dp0p5.cjs" %*
