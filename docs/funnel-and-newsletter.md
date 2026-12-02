# Free-template funnel and newsletter

The funnel app (templates.ravenshawai.com, repo `funnels`) writes into this same Supabase project. The CRM only **reads** it.

| Table | What it holds |
|---|---|
| `leads` | Everyone who opted in: freebie, stage (`phase`), utm fields, consent time and exact consent text, unsubscribed_at |
| `events` | Funnel events: page_view, cta_click, form_step1, signup, template_click, offer_click, audit_application, newsletter_cta_click, email_* |
| `email_sends` | The 5-email welcome sequence |
| `newsletter_issues` | The pre-written weekly emails, one set per stage (launch, systems, scale, wealth) |
| `newsletter_sends` | Which subscriber got which issue |

Also mirrored into the CRM's own tables: `landing_pages` / `landing_page_variants` / `lander_visits` / `landing_page_events` (slugs `template-*`), `mkt_landers`, and `contacts` (source "Free Template Funnel", tags `funnel-lead`, `phase-<stage>`, `interest-<offer>`) with timeline entries in `activities`.

Screens: Marketing → **Free offers** (funnel per freebie) and Marketing → **Newsletter** (subscribers by stage, per-email sends, opens, button clicks). Emails are written and scheduled in the funnel app (`/admin/newsletter`).
