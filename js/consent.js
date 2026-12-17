/*
 * consent.js -- participant information and consent shown before session 1.
 *
 * REPLACE the text below with the wording approved by the Krea IRB (Annexure 2) before
 * collecting data, and set the approval number. Change `version` whenever the text changes;
 * it is saved with every participant's data.
 */
window.TA_CONSENT = {
  version: "draft-2026-12-17",
  irb_number: "[Krea IRB approval number]",
  html: `
    <h2>Participant information and consent</h2>
    <p><b>Study:</b> How we judge the duration of sounds. Computational Cognition Laboratory,
      School of Interwoven Arts and Sciences, Krea University. Principal investigator: Dr Rakesh Sengupta.
      Ethics approval: {IRB}.</p>
    <p><b>What you will do.</b> You will listen to short tones through headphones and either say which
      of two tones lasted longer or hold a key down for as long as a tone lasted. There are
      <b>two sessions of about 50 minutes</b>, at least 24 hours apart. You will get the link for the second
      session at the end of the first.</p>
    <p><b>What you need.</b> A laptop or desktop computer with a keyboard, wired or wireless headphones,
      and a quiet place where you will not be interrupted. Please do not have coffee, tea or other
      caffeinated drinks in the 2 hours before each session.</p>
    <p><b>Risks and benefits.</b> There are no known risks beyond those of ordinary computer use. Keep the
      volume at a comfortable level. The study contributes to research on how the brain judges time.</p>
    <p><b>Your data.</b> We record your responses, response times and basic technical information about
      your browser and audio settings. We do not record your name or contact details with these data;
      you are identified only by a code. Anonymised data may be shared in a public research archive.</p>
    <p><b>Voluntary participation.</b> Taking part is voluntary. You may stop at any time without giving
      a reason by closing the window, and you may ask for your data to be withdrawn by writing to
      {EMAIL} with your participant code.</p>
    <p><b>Questions.</b> Write to {EMAIL}.</p>`,
};
