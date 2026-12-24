@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
"%P5_BOTS_TASK_NODE%" "%~dp0task-tool.cjs"
