#!/usr/bin/env python3
"""Build the standalone guide from Loop's authoritative API snapshots."""

from __future__ import annotations

import argparse
from collections import defaultdict
import html
import json
from pathlib import Path
import re
import subprocess
import tempfile


DOMAINS = {
    "workspace": "工作区与跨机器目录",
    "agent": "智能体配置与运维",
    "channel": "频道与成员",
    "announcement": "频道公告",
    "task": "任务、指派与执行",
    "project": "项目与资源",
    "milestone": "里程碑",
    "team": "团队与成员",
    "kb": "知识、云文档与来源",
    "drive": "网盘与文件",
    "dataspace": "数据空间",
    "dashboard": "仪表盘",
    "workflow": "工作流与运行",
    "scheduled-message": "定时消息",
    "review": "评审",
    "profile": "Agent 头像",
    "directory": "工作目录",
    "skill": "技能",
    "role": "角色",
}
RISK = {"read_only": "只读", "agent_scoped_mutation": "Agent 权限内写入", "approval": "审批"}
MCP_TITLES = {
    "message_send": "发送到准确目标",
    "message_history_read": "读取消息历史",
    "message_search": "搜索可见消息",
    "message_attachment_upload": "上传附件",
    "message_attachment_view": "下载附件",
    "message_reaction_set": "添加或撤回自己的表情",
    "message_reaction_list": "读取表情计数",
    "notification_get": "读取自己的通知状态",
    "notification_set": "设置自己是否关注后续消息",
    "memory_search": "检索持久记忆",
    "memory_commit": "提交已验证的记忆修改",
}


def escaped(value: object) -> str:
    return html.escape(str(value), quote=True)


def code(value: object) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, indent=2)
    return f"<pre><code>{escaped(text)}</code></pre>"


def expand_refs(value: object, root: dict, stack: tuple[str, ...] = ()) -> object:
    if isinstance(value, list):
        return [expand_refs(item, root, stack) for item in value]
    if not isinstance(value, dict):
        return value
    if "$ref" in value:
        ref = value["$ref"]
        if not isinstance(ref, str) or not ref.startswith("#/"):
            raise ValueError(f"Non-local schema reference: {ref!r}")
        if ref in stack:
            raise ValueError(f"Recursive schema requires a $defs projection: {ref}")
        resolved: object = root
        for part in ref[2:].split("/"):
            resolved = resolved[part.replace("~1", "/").replace("~0", "~")]
        merged = dict(resolved)
        merged.update({k: v for k, v in value.items() if k != "$ref"})
        return expand_refs(merged, root, (*stack, ref))
    return {k: expand_refs(v, root, stack) for k, v in value.items()}


def schema_fields(schema: dict) -> str:
    properties = schema.get("properties", {})
    if not properties:
        return "<p>该请求使用分支 Schema；展开完整输入 Schema 查看每个 action / mode 的字段。</p>"
    required = set(schema.get("required", []))
    rows = []
    for name, item in properties.items():
        if isinstance(item, bool):
            rows.append(f'<tr><td class="field">{escaped(name)}</td><td>{"任意值" if item else "禁止字段"}</td><td>{"由当前 Schema 接受。" if item else "此分支禁止提交该字段。"}</td></tr>')
            continue
        kind = item.get("type", "oneOf" if "oneOf" in item else "结构化值")
        constraints = []
        for key in ("enum", "const", "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"):
            if key in item:
                constraints.append(f"{key}={json.dumps(item[key], ensure_ascii=False)}")
        description = item.get("description", "")
        if not description and kind in ("object", "array"):
            description = "嵌套结构见完整输入 Schema。"
        if constraints:
            description += " " + "; ".join(constraints)
        marker = '<span class="required">必填</span>' if name in required else ""
        rows.append(f'<tr><td class="field">{escaped(name)}{marker}</td><td>{escaped(kind)}</td><td>{escaped(description)}</td></tr>')
    return '<div class="scroll"><table class="fields"><thead><tr><th>字段</th><th>类型</th><th>含义与限制</th></tr></thead><tbody>' + "".join(rows) + "</tbody></table></div>"


def schema_detail(title: str, schema: dict) -> str:
    return f'<details class="schema"><summary>{escaped(title)}</summary>{code(schema)}</details>'


def memory_tools(loop: Path) -> list[dict]:
    """Export the Memory owner's actual public tool definitions without executing tools."""
    source = '''package main
import (
    "encoding/json"
    "os"
    "go.pingkai.cn/loop/desktop/internal/mcp/memory"
)
func main() {
    if err := json.NewEncoder(os.Stdout).Encode(memory.NewHandler(nil, "").Tools()); err != nil { panic(err) }
}
'''
    # The temporary main lives under desktop so Go's internal-package boundary
    # is respected. NewHandler.Tools reads static definitions and needs no service.
    with tempfile.TemporaryDirectory(prefix=".api-guide-", dir=loop / "desktop") as directory:
        Path(directory, "main.go").write_text(source)
        result = subprocess.check_output(["go", "run", "."], cwd=directory, text=True)
    tools = json.loads(result)
    if not isinstance(tools, list) or not tools or len({tool["name"] for tool in tools}) != len(tools):
        raise ValueError("Invalid Memory tool catalog")
    return tools


def build(loop: Path, template: Path) -> str:
    openapi = json.loads((loop / "desktop/internal/exec/testdata/default_openapi.golden.json").read_text())
    inventory = json.loads((loop / "specs/daemon/loop-exec-action-inventory.json").read_text())
    audit = {f'/{item["domain"]}/{item["name"]}': item for item in inventory}
    if set(audit) != set(openapi["paths"]):
        raise ValueError("Exec inventory differs from OpenAPI paths")
    by_domain: dict[str, list[str]] = defaultdict(list)
    for path, methods in openapi["paths"].items():
        _, domain, action = path.split("/")
        operation = methods["post"]
        request = operation["requestBody"]["content"]["application/json"]
        input_schema = expand_refs(request["schema"], openapi)
        output_schema = expand_refs(operation["responses"]["200"]["content"]["application/json"]["schema"], openapi)
        examples = request.get("examples", {})
        if len(examples) != 1:
            raise ValueError(f"Expected one canonical request example for {path}")
        example = next(iter(examples.values()))
        policy = audit[path]
        search = " ".join([domain, action, DOMAINS.get(domain, domain), operation.get("summary", ""), operation.get("description", ""), json.dumps(input_schema, ensure_ascii=False)]).lower()
        body = f'<p><span class="pill">{escaped(RISK.get(policy["risk"], policy["risk"]))}</span><span class="pill">{escaped(policy["mutationReplay"])}</span></p>'
        if operation.get("description"):
            body += f'<p>{escaped(operation["description"])}</p>'
        body += '<p class="code-label">需要确认字段时 · 读取当前输入 Schema</p>'
        body += code({"argv": [domain, action, "--input-schema"]})
        body += schema_fields(input_schema)
        body += '<p class="code-label">推荐 · DSH loop_exec 工具参数；替换示例 ID / 路径</p>'
        body += code({"argv": [domain, action], "input": example["value"]})
        body += '<p class="code-label">原生 CLI 等价写法 · 仅用于已有 Exec 凭据的 Shell 环境</p>'
        body += code(f"loop exec {domain} {action} - <<'JSON'\n{json.dumps(example['value'], ensure_ascii=False, indent=2)}\nJSON")
        body += schema_detail("完整输入 Schema（含分支与嵌套约束）", input_schema)
        body += schema_detail("成功响应 Schema", output_schema)
        body += '<table><tbody>'
        for title, key in (("回读与后续", "canonicalFollowUp"), ("重试", "retryability"), ("重放依据", "replaySelector"), ("约束说明", "rationale")):
            if policy.get(key):
                body += f'<tr><th>{title}</th><td>{escaped(policy[key])}</td></tr>'
        body += '</tbody></table><p class="source-path">来源：Loop Exec OpenAPI ' + escaped(path) + ' · action inventory ' + escaped(domain + "." + action) + '</p>'
        by_domain[domain].append(f'<details class="api" id="exec-{escaped(domain)}-{escaped(action)}" data-domain="{escaped(domain)}" data-search="{escaped(search)}"><summary><b>{escaped(domain + " " + action)}</b><span>{escaped(operation["summary"])}</span></summary><div class="api-body">{body}</div></details>')
    cards = []
    for domain in sorted(by_domain, key=lambda x: list(DOMAINS).index(x) if x in DOMAINS else 999):
        cards.append(f'<div class="api-group" data-domain="{escaped(domain)}"><h3 class="domain-heading" id="domain-{escaped(domain)}">{escaped(DOMAINS.get(domain, domain))} <code>{escaped(domain)}</code></h3>' + "".join(by_domain[domain]) + '</div>')
    messages = json.loads((loop / "desktop/internal/mcp/message/testdata/loop_mcp_tool_defs.golden.json").read_text())
    messages.extend(memory_tools(loop))
    mcp_cards = []
    for tool in messages:
        name = tool["name"]
        schema = tool["inputSchema"]
        body = f'<p>{escaped(tool["description"])}</p>'
        body += schema_fields(schema) + schema_detail("完整 MCP 输入 Schema", schema)
        body += '<p class="source-path">调用：tools/call → params.name=' + escaped(name) + '，params.arguments 使用上方 Schema。</p>'
        mcp_cards.append(f'<details class="api" id="mcp-{escaped(name)}"><summary><b>{escaped(name)}</b><span>{escaped(MCP_TITLES.get(name,name))}</span></summary><div class="api-body">{body}</div></details>')
    sha = subprocess.check_output(["git", "-C", str(loop), "rev-parse", "--short=10", "HEAD"], text=True).strip()
    manager = (template.parent.parent / "plugins/loop-dsh/src/daemon-manager.ts").read_text()
    capability_match = re.search(r"export const REQUIRED_DAEMON_CAPABILITIES = (\[[^\]]+\]) as const;", manager)
    if not capability_match:
        raise ValueError("Cannot read the plugin's required daemon capabilities")
    capabilities = json.loads(capability_match.group(1))
    if not capabilities or len(set(capabilities)) != len(capabilities):
        raise ValueError("Invalid required daemon capability list")
    result = template.read_text()
    replacements = {
        "@@LOOP_SHA@@": escaped(sha),
        "@@ACTION_COUNT@@": str(len(audit)),
        "@@DOMAIN_COUNT@@": str(len(by_domain)),
        "@@DOMAIN_OPTIONS@@": "".join(f'<option value="{escaped(d)}">{escaped(d)} · {escaped(DOMAINS.get(d,d))}</option>' for d in sorted(by_domain)),
        "@@ACTION_CARDS@@": "\n".join(cards),
        "@@MCP_CARDS@@": "\n".join(mcp_cards),
        "@@DAEMON_CAPABILITIES@@": "、".join(f"<code>{escaped(c)}</code>" for c in capabilities),
    }
    for key, value in replacements.items():
        if result.count(key) != 1:
            raise ValueError(f"Template marker missing or repeated: {key}")
        result = result.replace(key, value)
    if re.search(r"@@[A-Z_]+@@", result):
        raise ValueError("Unexpanded template marker")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--loop-repo", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path(__file__).with_name("super-agent-api.html"))
    args = parser.parse_args()
    result = build(args.loop_repo.resolve(), Path(__file__).with_name("super-agent-api.template.html"))
    args.output.write_text(result)
    print(f"Wrote {args.output} ({len(result.encode())} bytes)")


if __name__ == "__main__":
    main()
