import { readBody, send, clip } from "./_lib/llm.js";

const APOLLO = "https://api.apollo.io/api/v1";

function safe(value, max = 180) {
  return clip(value, max).trim();
}

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Use POST" });

  const token = process.env.APOLLO_API_KEY;
  const dashboardToken = process.env.NICOM_DASHBOARD_TOKEN;
  if (!token) return send(res, 503, { error: "Apollo is not configured. Add APOLLO_API_KEY in Vercel Environment Variables and redeploy." });
  if (!dashboardToken) return send(res, 503, { error: "Secure dashboard sync is not configured. Add NICOM_DASHBOARD_TOKEN in Vercel Environment Variables and redeploy." });
  if (req.headers["x-dashboard-token"] !== dashboardToken) return send(res, 401, { error: "The dashboard access key is incorrect." });

  const body = await readBody(req);
  const leads = Array.isArray(body.leads) ? body.leads.slice(0, 100) : [];
  if (!leads.length) return send(res, 400, { error: "Select at least one lead to upload." });

  const accounts = [];
  const contacts = [];
  for (const lead of leads) {
    const company = safe(lead.company, 120);
    if (!company) continue;
    const domain = safe(lead.domain, 160).toLowerCase();
    const account = { name: company };
    if (domain) account.domain = domain;
    if (lead.website) account.website_url = safe(lead.website, 300);
    if (lead.phone) account.phone = safe(lead.phone, 50);
    if (lead.address) account.raw_address = safe(lead.address, 220);
    if (lead.category) account.industry = safe(lead.category, 100);
    accounts.push(account);

    const people = Array.isArray(lead.decisionMakers) ? lead.decisionMakers : [];
    for (const person of people) {
      const name = safe(person.name, 100);
      const parts = name.split(/\s+/).filter(Boolean);
      const contact = {
        organization_name: company,
        title: safe(person.title, 120)
      };
      if (parts.length) {
        contact.first_name = parts.shift();
        if (parts.length) contact.last_name = parts.join(" ");
      }
      if (person.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(person.email)) contact.email = safe(person.email, 160).toLowerCase();
      if (person.linkedinUrl) contact.linkedin_url = safe(person.linkedinUrl, 300);
      if (lead.website) contact.website_url = safe(lead.website, 300);
      if (lead.address) contact.present_raw_address = safe(lead.address, 220);
      if (lead.phone) contact.corporate_phone = safe(lead.phone, 50);
      if (contact.first_name || contact.email) contacts.push(contact);
    }
  }

  if (!accounts.length) return send(res, 400, { error: "The selected results did not contain valid company names." });

  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-cache",
    "x-api-key": token
  };

  try {
    const accountResponse = await fetch(APOLLO + "/accounts/bulk_create", {
      method: "POST",
      headers,
      body: JSON.stringify({
        accounts,
        append_label_names: ["Nicom-AI Cathy"],
        run_dedupe: true
      })
    });
    const accountData = await accountResponse.json();
    if (!accountResponse.ok) {
      console.error("Apollo account import failed", accountResponse.status, accountData);
      return send(res, accountResponse.status === 401 ? 401 : 502, {
        error: accountResponse.status === 401
          ? "Apollo rejected the API key. Check its permissions for bulk account creation."
          : "Apollo could not import the company records. Check the API key permissions and try again."
      });
    }

    let contactData = { created_contacts: [], existing_contacts: [] };
    if (contacts.length) {
      const contactResponse = await fetch(APOLLO + "/contacts/bulk_create", {
        method: "POST",
        headers,
        body: JSON.stringify({
          contacts: contacts.slice(0, 100),
          append_label_names: ["Nicom-AI Cathy"],
          run_dedupe: true
        })
      });
      contactData = await contactResponse.json();
      if (!contactResponse.ok) {
        console.error("Apollo contact import failed", contactResponse.status, contactData);
        return send(res, 207, {
          ok: false,
          partial: true,
          accounts: {
            created: accountData.created_accounts?.length || 0,
            existing: accountData.existing_accounts?.length || 0
          },
          error: "Company accounts were uploaded, but Apollo could not save the contact records. Check the contact-write permissions on the Apollo API key."
        });
      }
    }

    return send(res, 200, {
      ok: true,
      accounts: {
        created: accountData.created_accounts?.length || 0,
        existing: accountData.existing_accounts?.length || 0
      },
      contacts: {
        submitted: Math.min(contacts.length, 100),
        created: contactData.created_contacts?.length || 0,
        existing: contactData.existing_contacts?.length || 0
      },
      message: "Selected company accounts and available decision-maker contacts have been sent to Apollo and labelled Nicom-AI Cathy."
    });
  } catch (error) {
    console.error("Apollo sync error", error);
    return send(res, 502, { error: "The Apollo connection failed. Please try again shortly." });
  }
}
