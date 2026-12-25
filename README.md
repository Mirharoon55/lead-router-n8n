# lead-router-n8n

An n8n automation that takes the leads from a website form, drops the junk, puts the real ones into the CRM and tells sales about the hot ones.
The important part is what happens on a bad day: **if the CRM is down, no lead is lost.** It is saved and delivered later, without anybody doing anything.

## What it does

| Lead | The visitor sees | What happens |
|---|---|---|
| hot (60 points or more) | "received" | new contact in the CRM, one message to sales |
| normal | "received" | new contact in the CRM, no message |
| junk (filled hidden field, throwaway address, many links) | "received" | nothing, so the spammer learns nothing |
| no name or a broken address | what is missing | nothing |
| sent twice, or a double click | "received" | still one contact, one message |
| any lead while the CRM is down | "received" | saved in a table, the team is told, sent again every 10 minutes |

The points come from the budget, a company mail address, a real description and words like "deadline". All rules stand in one node, "Check and score", with the reason next to each one.

## The six workflows

| File | Job |
|---|---|
| [`1-lead-router`](workflows/1-lead-router.json) | receives the form, checks, scores, answers |
| [`2-send-to-crm`](workflows/2-send-to-crm.json) | searches the contact, creates it if it is new. The only place with the CRM address |
| [`3-tell-the-team`](workflows/3-tell-the-team.json) | posts to the chat. The only place with the chat address |
| [`4-send-saved-leads-again`](workflows/4-send-saved-leads-again.json) | every 10 minutes: delivers what was saved |
| [`5-alert-on-failure`](workflows/5-alert-on-failure.json) | tells the team when a workflow stops with an error |
| [`6-setup-run-once`](workflows/6-setup-run-once.json) | creates the table for the saved leads |

## Four traps it avoids

1. **The CRM is down for an hour.** Trying again three times is not enough for that. The lead goes into an n8n table and a second workflow delivers it when the CRM is back.
2. **The double click.** Two requests arrive together, both search the CRM, both find nothing, both create the contact. Searching first cannot prevent that. Here the CRM refuses the second one (409), and the workflow reads that as "already there", not as an error. Your CRM must refuse a second contact with the same address. HubSpot does; check it for yours.
3. **A stranger rings the whole team.** Someone writes `<!channel>` as a name, and in Slack every phone rings. The text is made harmless before it is sent.
4. **A failure nobody sees.** If even saving the lead fails, the visitor gets an error instead of a false "received", and the team gets an alert.

## How I know it works

`npm test` starts a real n8n with these workflows, a small fake CRM and a fake chat, and sends real requests:

```
ok    CRM down and no table to save in: the sender sees an error and the team gets an alert
ok    a hot lead is in the CRM and sales gets one message
ok    a normal lead is in the CRM and nobody is disturbed
ok    junk gets a friendly answer and never reaches the CRM
ok    a missing name or a broken address gets 400 and the reason
ok    without the right key nothing happens
ok    the same lead twice: one contact, one message
ok    a double click (two at the same moment): one contact, one message
ok    the CRM fails twice: the workflow tries again and the sender notices nothing
ok    the CRM is down: the lead is saved, the team is told, and it arrives later by itself
ok    text from a stranger cannot ring the whole channel
```

The test changes two triggers in its own copy: "every 10 minutes" becomes "every 5 seconds", and the setup starts from a web address, because nobody is there to click.

It has been tested against the fake CRM only, not against HubSpot or another real one.

## Use it

You need n8n 2.50 or newer.

1. Import the six files from [`workflows`](workflows).
2. In "Lead router", open the node "Lead form" and create the credential: header name `X-Lead-Key`, value = a long random text. Your website's server sends this header. Do not put the key into the page itself, where every visitor can read it.
3. In "Send lead to CRM" and "Tell the team", open the node "Settings" and enter your addresses. Add the login of your CRM to the two CRM nodes, and change the field names to the ones your CRM uses.
4. Run "Setup (run once)" one time.
5. Publish the other five.

A form field called `website_url` must be on the page but hidden. People leave it empty, bots fill it in.

## Run the test

You need Node 24.

```
npm install
npm test
```

`npm install` downloads n8n itself, which is large.

## Limits

- If the CRM creates a contact but its answer gets lost, the lead is saved and sent again. It is then already there, so there is no double contact, but sales gets no message for that lead.
- If two different leads come from the same mail address while the CRM is down, only the newer one is kept. When the CRM is up, a second lead from a known address changes nothing in the CRM.
- If the chat is down, a hot lead is still in the CRM, but the message for sales is lost after three tries.

## Work with me

Do you want a workflow like this for your own forms, mail or CRM? I build it for you: [Haroon Shahzad on Fiverr](https://www.fiverr.com/users/haroon_shahzad_).
