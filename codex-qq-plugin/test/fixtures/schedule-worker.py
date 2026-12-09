"""Keep production stdio, agent and tool execution. Script only the provider's decision."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))
import agent_worker
from test_agent_worker import ScriptedModel, call

plans = [
    {"action": "create", "kind": "reminder", "after_minutes": 10, "body": "交作业"},
    {"action": "create", "kind": "message", "after_minutes": 5, "body": "会议开始"},
    {"action": "list"},
    {"action": "edit", "selector": "交作业", "after_minutes": 30},
    {"action": "delete", "selector": "会议"},
    {"action": "list"},
]
model = ScriptedModel(responses=[call("manage_scheduled_task", fields) for fields in plans])
agent_worker.default_model_factory = lambda config: model
agent_worker.main()
