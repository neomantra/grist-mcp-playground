#!/bin/bash
# Integration test for grist-mcp server against a running Grist instance.
#
# Prerequisites:
#   - Grist running at GRIST_API_URL (default: http://localhost:8484)
#   - Valid GRIST_API_KEY
#
# Usage:
#   GRIST_API_URL=http://localhost:8484 GRIST_API_KEY=your-key ./test-integration.sh

set -euo pipefail

GRIST_API_URL="${GRIST_API_URL:-http://localhost:8484}"
GRIST_API_KEY="${GRIST_API_KEY:?Set GRIST_API_KEY}"
SERVER="node dist/index.js"
PASS=0
FAIL=0

# Helper: send a JSON-RPC request to the MCP server via stdio
mcp_call() {
  local id=$1
  local method=$2
  local params=$3

  printf '%s\n%s\n%s\n' \
    '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}' \
    '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
    "{\"jsonrpc\":\"2.0\",\"id\":$id,\"method\":\"$method\",\"params\":$params}" \
  | GRIST_API_URL="$GRIST_API_URL" GRIST_API_KEY="$GRIST_API_KEY" timeout 30 $SERVER 2>/dev/null \
  | tail -1
}

# Helper: call a tool and return the text content
call_tool() {
  local tool_name=$1
  local args=$2
  local response
  response=$(mcp_call 1 "tools/call" "{\"name\":\"$tool_name\",\"arguments\":$args}")
  echo "$response"
}

# Helper: extract text content from MCP tool response
extract_text() {
  python3 -c "
import sys, json
data = json.loads(sys.stdin.read())
if 'result' in data and 'content' in data['result']:
    for c in data['result']['content']:
        if c.get('type') == 'text':
            print(c['text'])
elif 'error' in data:
    print('ERROR:', json.dumps(data['error']))
else:
    print(json.dumps(data, indent=2))
"
}

assert_contains() {
  local label=$1
  local haystack=$2
  local needle=$3
  if echo "$haystack" | grep -q "$needle"; then
    echo "  PASS: $label"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $label (expected to find '$needle')"
    echo "    Got: $(echo "$haystack" | head -5)"
    FAIL=$((FAIL + 1))
  fi
}

assert_no_error() {
  local label=$1
  local response=$2
  if echo "$response" | grep -q '"isError":true'; then
    echo "  FAIL: $label (tool returned error)"
    echo "    $(echo "$response" | extract_text | head -3)"
    FAIL=$((FAIL + 1))
  elif echo "$response" | grep -q '"error"'; then
    local err=$(echo "$response" | python3 -c "import sys,json; d=json.loads(sys.stdin.read()); print(d.get('error',{}).get('message',''))" 2>/dev/null)
    if [ -n "$err" ]; then
      echo "  FAIL: $label (RPC error: $err)"
      FAIL=$((FAIL + 1))
    else
      echo "  PASS: $label"
      PASS=$((PASS + 1))
    fi
  else
    echo "  PASS: $label"
    PASS=$((PASS + 1))
  fi
}

echo "=== Grist MCP Server Integration Tests ==="
echo "Server: $GRIST_API_URL"
echo ""

# ─── Test 1: list_documents ──────────────────────────────────────────
echo "Test 1: list_documents"
RESP=$(call_tool "list_documents" '{"org_id": 0}')
assert_no_error "list_documents returns without error" "$RESP"
TEXT=$(echo "$RESP" | extract_text)
assert_contains "response contains Personal workspace" "$TEXT" "Personal"

# ─── Test 2: create_document ─────────────────────────────────────────
echo ""
echo "Test 2: create_document"
# First get the workspace ID
WS_ID=$(echo "$TEXT" | python3 -c "import sys,json; data=json.loads(sys.stdin.read()); print(data[0]['id'])")
echo "  Workspace ID: $WS_ID"

RESP=$(call_tool "create_document" "{\"workspace_id\": $WS_ID, \"name\": \"MCP Test Doc\"}")
assert_no_error "create_document returns without error" "$RESP"
DOC_ID=$(echo "$RESP" | extract_text | grep -o '[a-zA-Z0-9_-]*$' | tail -1)
echo "  Document ID: $DOC_ID"

# ─── Test 3: create_tables ──────────────────────────────────────────
echo ""
echo "Test 3: create_tables"
RESP=$(call_tool "create_tables" "{
  \"doc_id\": \"$DOC_ID\",
  \"tables\": [
    {
      \"id\": \"Companies\",
      \"columns\": [
        {\"id\": \"Name\", \"fields\": {\"type\": \"Text\"}},
        {\"id\": \"Industry\", \"fields\": {\"type\": \"Choice\", \"widgetOptions\": \"{\\\"choices\\\": [\\\"Tech\\\", \\\"Finance\\\", \\\"Healthcare\\\"]}\"}}
      ]
    },
    {
      \"id\": \"Contacts\",
      \"columns\": [
        {\"id\": \"Full_Name\", \"fields\": {\"type\": \"Text\"}},
        {\"id\": \"Email\", \"fields\": {\"type\": \"Text\"}},
        {\"id\": \"Company\", \"fields\": {\"type\": \"Ref:Companies\"}}
      ]
    }
  ]
}")
assert_no_error "create_tables returns without error" "$RESP"
TEXT=$(echo "$RESP" | extract_text)
assert_contains "Companies table created" "$TEXT" "Companies"
assert_contains "Contacts table created" "$TEXT" "Contacts"

# ─── Test 4: describe_document ───────────────────────────────────────
echo ""
echo "Test 4: describe_document"
RESP=$(call_tool "describe_document" "{\"doc_id\": \"$DOC_ID\"}")
assert_no_error "describe_document returns without error" "$RESP"
TEXT=$(echo "$RESP" | extract_text)
assert_contains "schema shows Companies class" "$TEXT" "class Companies"
assert_contains "schema shows Contacts class" "$TEXT" "class Contacts"
assert_contains "schema shows Name: str" "$TEXT" "Name: str"
assert_contains "schema shows Company: Companies (Ref)" "$TEXT" "Company: Companies"
assert_contains "schema shows Industry as Literal" "$TEXT" "Literal"

# ─── Test 5: add_records ────────────────────────────────────────────
echo ""
echo "Test 5: add_records"
RESP=$(call_tool "add_records" "{
  \"doc_id\": \"$DOC_ID\",
  \"table_id\": \"Companies\",
  \"records\": [
    {\"fields\": {\"Name\": \"Acme Corp\", \"Industry\": \"Tech\"}},
    {\"fields\": {\"Name\": \"Global Bank\", \"Industry\": \"Finance\"}},
    {\"fields\": {\"Name\": \"MedCo\", \"Industry\": \"Healthcare\"}}
  ]
}")
assert_no_error "add_records to Companies" "$RESP"

RESP=$(call_tool "add_records" "{
  \"doc_id\": \"$DOC_ID\",
  \"table_id\": \"Contacts\",
  \"records\": [
    {\"fields\": {\"Full_Name\": \"Alice Smith\", \"Email\": \"alice@acme.com\", \"Company\": 1}},
    {\"fields\": {\"Full_Name\": \"Bob Jones\", \"Email\": \"bob@globalbank.com\", \"Company\": 2}},
    {\"fields\": {\"Full_Name\": \"Carol Lee\", \"Email\": \"carol@acme.com\", \"Company\": 1}}
  ]
}")
assert_no_error "add_records to Contacts" "$RESP"

# ─── Test 6: get_records ────────────────────────────────────────────
echo ""
echo "Test 6: get_records"
RESP=$(call_tool "get_records" "{\"doc_id\": \"$DOC_ID\", \"table_id\": \"Companies\"}")
assert_no_error "get_records from Companies" "$RESP"
TEXT=$(echo "$RESP" | extract_text)
assert_contains "records contain Acme Corp" "$TEXT" "Acme Corp"

# With filter
RESP=$(call_tool "get_records" "{\"doc_id\": \"$DOC_ID\", \"table_id\": \"Contacts\", \"filter\": {\"Company\": [1]}}")
assert_no_error "get_records with filter" "$RESP"
TEXT=$(echo "$RESP" | extract_text)
assert_contains "filtered to Acme contacts" "$TEXT" "Alice"
assert_contains "filtered to Acme contacts (2)" "$TEXT" "Carol"

# ─── Test 7: update_records ─────────────────────────────────────────
echo ""
echo "Test 7: update_records"
RESP=$(call_tool "update_records" "{
  \"doc_id\": \"$DOC_ID\",
  \"table_id\": \"Companies\",
  \"records\": [{\"id\": 1, \"fields\": {\"Name\": \"Acme Corporation\"}}]
}")
assert_no_error "update_records" "$RESP"

# Verify
RESP=$(call_tool "get_records" "{\"doc_id\": \"$DOC_ID\", \"table_id\": \"Companies\", \"filter\": {\"id\": [1]}}")
TEXT=$(echo "$RESP" | extract_text)
assert_contains "record updated" "$TEXT" "Acme Corporation"

# ─── Test 8: add_columns (formula) ──────────────────────────────────
echo ""
echo "Test 8: add_columns (with formula)"
RESP=$(call_tool "add_columns" "{
  \"doc_id\": \"$DOC_ID\",
  \"table_id\": \"Companies\",
  \"columns\": [
    {\"id\": \"Contact_Count\", \"fields\": {\"type\": \"Int\", \"isFormula\": true, \"formula\": \"len(Contacts.lookupRecords(Company=\\$id))\"}}
  ]
}")
assert_no_error "add formula column" "$RESP"

# Verify formula works
RESP=$(call_tool "get_records" "{\"doc_id\": \"$DOC_ID\", \"table_id\": \"Companies\"}")
TEXT=$(echo "$RESP" | extract_text)
assert_contains "formula computed (Acme has 2 contacts)" "$TEXT" '"Contact_Count": 2'

# ─── Test 9: run_sql ────────────────────────────────────────────────
echo ""
echo "Test 9: run_sql"
RESP=$(call_tool "run_sql" "{
  \"doc_id\": \"$DOC_ID\",
  \"sql\": \"SELECT c.Full_Name, co.Name as Company FROM Contacts c JOIN Companies co ON c.Company = co.id ORDER BY c.Full_Name\"
}")
assert_no_error "run_sql with JOIN" "$RESP"
TEXT=$(echo "$RESP" | extract_text)
assert_contains "SQL join result" "$TEXT" "Alice Smith"

# ─── Test 10: create_page (UI tools) ────────────────────────────────
echo ""
echo "Test 10: create_page"
RESP=$(call_tool "create_page" "{
  \"doc_id\": \"$DOC_ID\",
  \"name\": \"CRM Dashboard\",
  \"widgets\": [
    {\"table_id\": \"Companies\", \"type\": \"grid\", \"title\": \"Companies\"},
    {\"table_id\": \"Contacts\", \"type\": \"grid\", \"title\": \"Contacts\", \"link_to\": \"Companies\", \"link_column\": \"Company\"}
  ],
  \"layout\": \"side_by_side\"
}")
assert_no_error "create_page with linked widgets" "$RESP"
TEXT=$(echo "$RESP" | extract_text)
assert_contains "page name returned" "$TEXT" "CRM Dashboard"
assert_contains "Companies widget created" "$TEXT" "Companies"
assert_contains "Contacts widget created" "$TEXT" "Contacts"

# ─── Test 11: add_widget_to_page ─────────────────────────────────────
echo ""
echo "Test 11: add_widget_to_page"
RESP=$(call_tool "add_widget_to_page" "{
  \"doc_id\": \"$DOC_ID\",
  \"page_name\": \"CRM Dashboard\",
  \"table_id\": \"Contacts\",
  \"type\": \"chart\",
  \"title\": \"Contacts by Company\",
  \"chart_type\": \"pie\"
}")
assert_no_error "add chart widget to page" "$RESP"
TEXT=$(echo "$RESP" | extract_text)
assert_contains "chart widget added" "$TEXT" "Contacts by Company"

# ─── Test 12: rename_page ───────────────────────────────────────────
echo ""
echo "Test 12: rename_page"
RESP=$(call_tool "rename_page" "{
  \"doc_id\": \"$DOC_ID\",
  \"old_name\": \"CRM Dashboard\",
  \"new_name\": \"CRM Overview\"
}")
assert_no_error "rename_page" "$RESP"
TEXT=$(echo "$RESP" | extract_text)
assert_contains "page renamed" "$TEXT" "CRM Overview"

# ─── Test 13: create_summary_table ───────────────────────────────────
echo ""
echo "Test 13: create_summary_table"
RESP=$(call_tool "create_summary_table" "{
  \"doc_id\": \"$DOC_ID\",
  \"table_id\": \"Companies\",
  \"group_by\": [\"Industry\"],
  \"title\": \"Companies by Industry\"
}")
assert_no_error "create_summary_table" "$RESP"
TEXT=$(echo "$RESP" | extract_text)
assert_contains "summary table created" "$TEXT" "Industry"

# ─── Test 14: delete_records ────────────────────────────────────────
echo ""
echo "Test 14: delete_records"
RESP=$(call_tool "delete_records" "{
  \"doc_id\": \"$DOC_ID\",
  \"table_id\": \"Contacts\",
  \"record_ids\": [3]
}")
assert_no_error "delete_records" "$RESP"

# Verify
RESP=$(call_tool "get_records" "{\"doc_id\": \"$DOC_ID\", \"table_id\": \"Contacts\"}")
TEXT=$(echo "$RESP" | extract_text)
assert_contains "Carol deleted (only 2 contacts remain)" "$TEXT" '"id": 1'

# ─── Test 15: apply_user_actions ─────────────────────────────────────
echo ""
echo "Test 15: apply_user_actions"
RESP=$(call_tool "apply_user_actions" "{
  \"doc_id\": \"$DOC_ID\",
  \"actions\": [[\"RenameTable\", \"Companies\", \"Organizations\"]]
}")
assert_no_error "apply_user_actions (rename table)" "$RESP"

# Verify
RESP=$(call_tool "describe_document" "{\"doc_id\": \"$DOC_ID\"}")
TEXT=$(echo "$RESP" | extract_text)
assert_contains "table renamed to Organizations" "$TEXT" "class Organizations"

# ─── Summary ─────────────────────────────────────────────────────────
echo ""
echo "=== Results ==="
echo "  Passed: $PASS"
echo "  Failed: $FAIL"
echo ""

if [ "$FAIL" -gt 0 ]; then
  echo "SOME TESTS FAILED"
  exit 1
else
  echo "ALL TESTS PASSED"
fi
