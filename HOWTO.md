# How to Vibe-Code a Grist Application with grist-mcp

This guide walks through building a real application — an internship program application tracker for [MISI](https://misi.brain-stm.org/) (Machine Intelligence Senior Internship) — using the grist-mcp server and an LLM.

## What You'll Build

A complete application management system with:
- **4 tables** with typed columns, references, and formula columns
- **4 pages** with linked widgets, charts, cards, and forms
- **Sample data** with realistic applicant profiles and reviewer scores

The finished app has an Application Review dashboard, a Pipeline overview with charts, a Reviewer Dashboard, and an Application Form.

## Prerequisites

1. A running Grist instance (local Docker or hosted)
2. An API key
3. The grist-mcp server configured in your LLM client

### Quick Docker Setup

```bash
docker run -d --name grist -p 8484:8484 \
  -v /tmp/grist-data:/persist \
  -e GRIST_DEFAULT_EMAIL=you@example.com \
  gristlabs/grist
```

Then open http://localhost:8484, click your profile icon, and create an API key.

### Configure grist-mcp

In your Claude Code settings (`~/.claude/settings.json`):

```json
{
  "mcpServers": {
    "grist": {
      "command": "node",
      "args": ["/path/to/grist-mcp/dist/index.js"],
      "env": {
        "GRIST_API_URL": "http://localhost:8484",
        "GRIST_API_KEY": "your-api-key"
      }
    }
  }
}
```

## Step 1: Create the Document

**Prompt:** "Create a new Grist document called 'MISI Internship Applications'"

The LLM uses two tools:

```
list_documents(org_id=0)           → finds workspace ID
create_document(workspace_id=2, name="MISI Internship Applications")  → returns doc ID
```

## Step 2: Design and Create Tables

**Prompt:** "Create tables for managing internship applications. I need to track cohorts/sessions, student applications with their essays and status, reviewers, and individual reviews with scores."

The LLM calls `create_tables` with the full schema. Here's what it creates:

### Cohorts
| Column | Type | Description |
|--------|------|-------------|
| Name | Text | e.g. "Summer 2026" |
| Start_Date | Date | Program start |
| End_Date | Date | Program end |
| Capacity | Int | Max students |
| Status | Choice | Planning, Accepting Applications, Closed, In Progress, Completed |

### Applications
| Column | Type | Description |
|--------|------|-------------|
| First_Name | Text | |
| Last_Name | Text | |
| Email | Text | |
| Phone | Text | |
| School | Text | |
| Graduation_Year | Int | |
| Parent_Name | Text | Required for minors |
| Parent_Email | Text | |
| Interest_Statement | Text | Essay: why they want to join |
| Experience_Level | Choice | None, Beginner, Some, Experienced |
| What_To_Learn | Text | Essay: learning goals |
| Prior_Projects | Text | Essay: relevant experience |
| Cohort | Ref:Cohorts | Which program session |
| Status | Choice | Submitted, Under Review, Accepted, Waitlisted, Rejected |
| Submitted_At | Date | |
| Decision_Date | Date | |
| Notes | Text | Internal notes |

### Reviewers
| Column | Type | Description |
|--------|------|-------------|
| Name | Text | |
| Email | Text | |
| Role | Choice | Program Director, Lead Mentor, Mentor, Volunteer |

### Reviews
| Column | Type | Description |
|--------|------|-------------|
| Application | Ref:Applications | Which application |
| Reviewer | Ref:Reviewers | Who reviewed it |
| Curiosity_Score | Int | 1-5 rating |
| Communication_Score | Int | 1-5 rating |
| Motivation_Score | Int | 1-5 rating |
| Comments | Text | Written feedback |
| Recommendation | Choice | Strong Accept, Accept, Neutral, Reject |
| Review_Date | Date | |

The MCP tool call:

```json
{
  "tool": "create_tables",
  "arguments": {
    "doc_id": "brBMQG79cDGwxEYWApbptV",
    "tables": [
      {
        "id": "Cohorts",
        "columns": [
          {"id": "Name", "fields": {"type": "Text"}},
          {"id": "Status", "fields": {"type": "Choice", "widgetOptions": "{\"choices\": [\"Planning\", \"Accepting Applications\", \"Closed\", \"In Progress\", \"Completed\"]}"}}
        ]
      }
    ]
  }
}
```

**Key insight:** Create tables that are referenced by other tables first (Cohorts and Reviewers before Applications and Reviews), so `Ref:` columns resolve correctly.

## Step 3: Add Formula Columns

**Prompt:** "Add computed columns: full name on Applications, average score on Reviews, and application/accepted counts on Cohorts."

The LLM calls `add_columns` for each table:

### On Reviews — Average Score
```python
round(($Curiosity_Score + $Communication_Score + $Motivation_Score) / 3.0, 1)
```

### On Applications — Full Name, Review Count, Average Score
```python
# Full_Name
$First_Name + " " + $Last_Name

# Review_Count
len(Reviews.lookupRecords(Application=$id))

# Avg_Score
reviews = Reviews.lookupRecords(Application=$id)
if len(reviews) == 0:
    return None
scores = [r.Curiosity_Score + r.Communication_Score + r.Motivation_Score for r in reviews]
return round(sum(scores) / (len(scores) * 3.0), 1)
```

### On Cohorts — Application Count, Accepted Count, Spots Remaining
```python
# Application_Count
len(Applications.lookupRecords(Cohort=$id))

# Accepted_Count
len(Applications.lookupRecords(Cohort=$id, Status="Accepted"))

# Spots_Remaining
$Capacity - $Accepted_Count
```

The MCP tool call:

```json
{
  "tool": "add_columns",
  "arguments": {
    "doc_id": "brBMQG79cDGwxEYWApbptV",
    "table_id": "Reviews",
    "columns": [{
      "id": "Average_Score",
      "fields": {
        "type": "Numeric",
        "isFormula": true,
        "formula": "round(($Curiosity_Score + $Communication_Score + $Motivation_Score) / 3.0, 1)"
      }
    }]
  }
}
```

**Key insight:** Grist formulas use `$column` for the current row and `Table.lookupRecords(Column=value)` for cross-table queries. All formulas are Python.

## Step 4: Add Sample Data

**Prompt:** "Add a Summer 2026 cohort, three reviewers, seven student applications with realistic essays, and reviews for the applications that are under review or accepted."

The LLM calls `add_records` for each table:

```json
{
  "tool": "add_records",
  "arguments": {
    "doc_id": "brBMQG79cDGwxEYWApbptV",
    "table_id": "Applications",
    "records": [
      {
        "fields": {
          "First_Name": "Aisha",
          "Last_Name": "Johnson",
          "Email": "aisha.j@email.com",
          "School": "Lincoln High School",
          "Graduation_Year": 2026,
          "Interest_Statement": "I have always been fascinated by how apps work...",
          "Experience_Level": "Beginner - tried a tutorial",
          "Cohort": 1,
          "Status": "Under Review",
          "Submitted_At": 1738368000
        }
      }
    ]
  }
}
```

**Key insight:** For `Ref` columns (like `Cohort`), pass the row ID (integer) of the referenced record, not the display value.

## Step 5: Build the Application Review Page

**Prompt:** "Create an Application Review page with the applications grid on the left, linked reviews below it, and an applicant detail card on the right."

The LLM calls `create_page` with linked widgets:

```json
{
  "tool": "create_page",
  "arguments": {
    "doc_id": "brBMQG79cDGwxEYWApbptV",
    "name": "Application Review",
    "widgets": [
      {"table_id": "Applications", "type": "grid", "title": "Applications"},
      {
        "table_id": "Reviews", "type": "grid", "title": "Reviews",
        "link_to": "Applications", "link_column": "Application"
      },
      {
        "table_id": "Applications", "type": "card", "title": "Applicant Detail",
        "link_to": "Applications"
      }
    ],
    "layout": "side_by_side"
  }
}
```

This creates a page where:
- Clicking an application in the grid filters the Reviews to show only that applicant's reviews
- The card on the right shows the full detail of the selected application (essay responses, etc.)

**Key insight:** `link_to` + `link_column` creates reference-based linking (master-detail via a Ref column). `link_to` without `link_column` creates cursor-based linking (same table, follows selection).

## Step 6: Build the Pipeline Dashboard

**Prompt:** "Create a Pipeline Dashboard with a pie chart showing applications by status, a cohort summary card, and a full applications grid."

The LLM calls `create_page` with a summary widget:

```json
{
  "tool": "create_page",
  "arguments": {
    "doc_id": "brBMQG79cDGwxEYWApbptV",
    "name": "Pipeline Dashboard",
    "widgets": [
      {
        "table_id": "Applications", "type": "chart", "title": "Applications by Status",
        "chart_type": "pie", "group_by": ["Status"]
      },
      {"table_id": "Cohorts", "type": "card", "title": "Current Cohort"},
      {"table_id": "Applications", "type": "grid", "title": "All Applications"}
    ]
  }
}
```

The `group_by` parameter creates a summary table (grouped view) — Grist automatically counts records per group.

## Step 7: Build the Reviewer Dashboard

**Prompt:** "Create a Reviewer Dashboard with the reviewers list on the left and their reviews on the right, linked by reviewer."

```json
{
  "tool": "create_page",
  "arguments": {
    "doc_id": "brBMQG79cDGwxEYWApbptV",
    "name": "Reviewer Dashboard",
    "widgets": [
      {"table_id": "Reviewers", "type": "grid", "title": "Reviewers"},
      {
        "table_id": "Reviews", "type": "grid", "title": "Their Reviews",
        "link_to": "Reviewers", "link_column": "Reviewer"
      }
    ],
    "layout": "side_by_side"
  }
}
```

## Step 8: Add an Application Form

**Prompt:** "Create a form page where students can submit their applications."

```json
{
  "tool": "create_page",
  "arguments": {
    "doc_id": "brBMQG79cDGwxEYWApbptV",
    "name": "Apply",
    "widgets": [
      {"table_id": "Applications", "type": "form", "title": "MISI Internship Application"}
    ]
  }
}
```

Grist automatically generates a form UI from the table's columns. The form can be shared via a public link.

## Step 9: Verify

**Prompt:** "Show me the document schema"

The LLM calls `describe_document` and returns:

```python
class Cohorts:
    Name: str
    Start_Date: datetime.date
    End_Date: datetime.date
    Capacity: int
    Status: Literal['Planning', 'Accepting Applications', 'Closed', 'In Progress', 'Completed']
    Application_Count: int   # = len(Applications.lookupRecords(Cohort=$id))
    Accepted_Count: int      # = len(Applications.lookupRecords(Cohort=$id, Status="Accepted"))
    Spots_Remaining: int     # = $Capacity - $Accepted_Count

class Applications:
    First_Name: str
    Last_Name: str
    Email: str
    Phone: str
    School: str
    Graduation_Year: int
    Parent_Name: str
    Parent_Email: str
    Interest_Statement: str
    Experience_Level: Literal['None - just curious!', 'Beginner - tried a tutorial', 'Some - built a small project', 'Experienced - code regularly']
    What_To_Learn: str
    Prior_Projects: str
    Cohort: Cohorts
    Status: Literal['Submitted', 'Under Review', 'Accepted', 'Waitlisted', 'Rejected']
    Submitted_At: datetime.date
    Decision_Date: datetime.date
    Notes: str
    Full_Name: str           # = $First_Name + " " + $Last_Name
    Review_Count: int        # = len(Reviews.lookupRecords(Application=$id))
    Avg_Score: float         # formula column

class Reviewers:
    Name: str
    Email: str
    Role: Literal['Program Director', 'Lead Mentor', 'Mentor', 'Volunteer']

class Reviews:
    Application: Applications
    Reviewer: Reviewers
    Curiosity_Score: int
    Communication_Score: int
    Motivation_Score: int
    Comments: str
    Recommendation: Literal['Strong Accept', 'Accept', 'Neutral', 'Reject']
    Review_Date: datetime.date
    Average_Score: float     # = round(($Curiosity_Score + $Communication_Score + $Motivation_Score) / 3.0, 1)
```

## Tips for Vibe-Coding with grist-mcp

1. **Start with the use case, not the schema.** Describe what you want ("I need to track internship applications") and let the LLM design the tables.

2. **Create referenced tables first.** If Applications references Cohorts, create Cohorts before Applications so the `Ref:Cohorts` type resolves.

3. **Use `describe_document` often.** It returns the schema in a format the LLM understands deeply — use it before writing formulas or adding columns.

4. **Formulas are Python.** Use `$Column` for current row, `Table.lookupRecords(Key=value)` for cross-table queries, and standard Python for everything else.

5. **Widget linking is powerful.** `link_to` + `link_column` creates master-detail filtering. This is how you build dashboards where clicking a row in one widget filters another.

6. **Use `run_sql` for analysis.** Once data is in, SQL queries with JOINs across tables are great for ad-hoc questions.

7. **The form widget is free.** Adding a `form` widget type to any table gives you an instant data-entry form that can be shared publicly.

8. **`apply_user_actions` is the escape hatch.** For anything the high-level tools don't cover (renaming tables, advanced metadata operations), use raw UserActions.
