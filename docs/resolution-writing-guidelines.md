# CRM Case Resolution Writing Guidelines (TAMM, 25 June 2025)

Text version of CRM_Case_Resolution_Writing_Guidelines_ENG.pdf. Arabic examples from the original slides are summarised in English where the extracted text was not reliable.

This document is the source of truth for the portal's writing help (ADR 0003):

- `src/resolution-style.ts` turns the mechanical standards into the style check and its Fix buttons (English only). Its tests use the do and don't examples below.
- `src/server/ollama-local.mjs` (`wordingInstructions`, `wordingExamples`) turns the "AI prompt for resolutions" and the examples into the prompt for Suggested wording.

Update those two places when this document changes.

## Core standards (apply to Case Description and Case Resolution)

### Tone and language
- Use simple, direct language that is easy to understand
- Write in British English (licence, programme, colour, centre, organise)
- Avoid legal jargon, technical terms and unnecessary formality
- Use a neutral and respectful tone

### Writing mechanics and capitalisation
- Always capitalise "I" when quoting the customer directly
- Begin every sentence with a capital letter
- Use sentence case (no all-lowercase or ALL CAPS)
- Use proper grammar and punctuation throughout

### Structure and clarity
- Use active voice
- Present key information in clear, concise sentences
- Use bullet points or short paragraphs where needed
- Leave a single blank line between paragraphs

### Formatting standards
- Dates: day month year (15 April 2025), no slashes or shortened years
- Time: 12-hour clock with AM/PM, midnight or noon (10:30 AM, 1:00 PM, Midnight)
- Phone numbers: include country code and space out groups (+971 50 1234 567)
- Currency: AED with commas and decimals (AED 35,000 / AED 120.50), not 35000, AED120.5 or AED35k

## 1. Case Description

Mirrors the customer's intent: a clear, factual summary of the request or issue, documented on the customer's behalf in a respectful, neutral tone. Use first-person voice only when reflecting the customer's original wording.

Each case description should:
- Summarise the customer's enquiry in one or two lines
- Use plain, objective language
- Avoid internal system notes, agent commentary or unnecessary history
- Highlight key facts relevant to the resolution (service requested, missing document, complaint)
- Be clear enough that any team member or customer can understand the issue
- Be specific enough for proper routing; clarify generic phrases like "issue with service" or "not working" (which service, what exactly is not working)
- Avoid typos and language errors

AI prompt for case descriptions: Rewrite the following into a clear, concise case description. Summarise the request or issue in one or two lines; use simple, objective, neutral Arabic or English; avoid third-person references; apply the shared writing guidelines including TOV, format and structure.

## 2. Case Resolution

The resolution is visible to the customer in the case notification and on the TAMM app and portal. It must be clear, actionable and reassuring, follow the Tone of Voice, and reflect the final outcome or next step. These standards form part of the quality review criteria; resolutions that miss them are returned for revision.

- Start with the key action or outcome and focus on what is relevant to the customer
- Use the customer's preferred language as indicated in the case (Arabic or English)
- Use clear, customer-friendly language; avoid formal or technical wording
- Follow the approved writing and formatting standards above
- Maintain a human and empathetic tone, including for rejections or complex matters
- Address customers in the singular form (Arabic: طلبك not طلبكم)
- Do not redirect to other channels (phone, email, in person) unless documented in a published Knowledge Article
- Attach final response evidence where the resolution is marked final
- Operational details, staff actions or sensitive content go in the internal notes (Timeline), never in the resolution

AI prompt for resolutions: Rewrite the following internal message into a clear, concise, actionable response for the customer. Remove introductory phrases; use simple, direct Arabic/English; focus only on outcome and next steps; keep it professional, helpful and neutral; use active voice addressing the customer directly ("We contacted you", not "The customer was contacted"); always use the singular form in Arabic; apply the writing guidelines.

Tips:
- Always review AI output for accuracy before using it
- Specify formatting such as bullet points in the request
- For multiple actions, ask for them in priority order
- For bilingual output, finalise English first, then request the translation separately

## Do and don't examples

| Standard | Do | Don't |
|---|---|---|
| Simple, direct language | You can update your (xxx) by visiting the nearest service centre or through the TAMM app. | Kindly be advised that in order to update your (xxx), it is required that you visit... |
| British spelling | licence, organise, customise, centre | license, organize, customize, center |
| No greetings, acknowledgements or satisfaction phrases (already in the automated email) | To renew your driving licence, please (xxx) | Dear Customer, Thank you for contacting Abu Dhabi Contact centre, To renew... |
| Capitalisation and punctuation | I have raised the request. Let me know if there is anything else I can help you with. | i have raised the request let me know... |
| Sentence case | Your permit has been renewed. | YOUR PERMIT HAS BEEN RENEWED |
| Active voice | Submit the documents online. | The documents should be submitted online. |
| Start with the action | Upload a copy of your Emirates ID. | Please be informed that you need to upload... |
| Bullets for steps | Log into your account / Tap on 'Apply' / Upload your documents | You need to log in, then apply, then upload... |
| Include direct links | Apply online: https://www.tamm.abudhabi | You can apply online. (no link) |

## 2.1 FCR examples (first contact resolution)

- Status check (~6% of "My request" queries). Do: "Check your application status for Economic Licence Renewal through the TAMM app or portal: Go to the homepage; Tap 'My TAMM'; Select 'My Requests' or 'Service Status' to view updates." Don't: "The customer was informed with the information through the Investor Dashboard."
- Request amendment or cancellation (Arabic). Do: short numbered steps starting with logging in to TAMM, then the "My Requests" section, then the action. Don't: one long run-on sentence of navigation.
- Digital service request (~60% of queries). Do: "Apply for Pest Control service through: (link)" or the Arabic equivalent with the direct link. Don't: "Dear Customer, through this service, you can apply for..."
- Duplicate case. Do: "We've received another request for the same (issue/service name) via phone, under reference number: 250506-6039498. To avoid confusion and ensure smoother follow-up, we'll close this case and continue supporting you through the original request." Don't: "Dear Customer, Kindly note that you have duplicate case..."

## 2.2 Non-FCR examples

- Request for service (People of Determination parking permit renewal, Arabic). Do: state the request was received, the Customer Happiness team contacted you by phone and email and explained you can apply through TAMM, and the request was submitted on your behalf with reference PPOD-202504681. Don't: greeting by name, long narrative, "thank you for contacting us" sign-off. Standards: avoid greetings, simplify structure, active voice, remove unnecessary detail.
- Suggestion. Do: "Your proposal to add an additional bus to Route Musaffah-110 during peak hours has been shared with the Integrated Transport Centre for their review." Standards: lead with action, remove formal phrases.
- Compliment (Arabic). Do: one line stating a thanks request was created with its number and forwarded to the relevant entity. Standards: concise, no formality, clear outcome.
- Compliment (English). Do: "Thank you for your message. Your feedback has been shared with the team." Standards: simple, helpful, no greetings or sign-offs.
- Incident (Arabic, waste bins). Do: state you were contacted about the 240 litre bin request, that this bin category was discontinued, and only 1100 litre bins are now available in the area per the approved plan; see attachments. Standards: action-oriented, clear explanation, no greeting.

## Notification example (English)

After: "The service has been provided. The pesticide treatment will continue working for up to 15 days as the infestation clears. If you still see pests after 15 days, contact us again." Replaces a long message with "Dear Client", entity introduction and "kindly call again".

## 3. Declined cases

Decline only when a case is clearly out of scope. If scope is unclear due to missing information, request the details instead.

- Provide a clear, brief, accurate reason for the decline
- Offer alternatives if available (the correct entity or next step)
- Avoid generic or templated phrases like "this request is rejected"
- Use simple, plain language so the Contact Centre agent can act on it
- Do not redirect without explaining why and giving enough context
- Do not decline when the scope is unclear
