const path = require("path");
const express = require("express");
const { SpamClassifier } = require("./lib/spamClassifier");

const PORT = Number(process.env.PORT) || 3000;
const MODEL_PATH = path.join(__dirname, "model", "spam_model.json");
const MAX_EMAIL_LENGTH = 10000;
const MIN_EMAIL_LENGTH = 3;
const MAX_SUBJECT_LENGTH = 300;

let classifier;
try {
  classifier = SpamClassifier.load(MODEL_PATH);
} catch (err) {
  if (process.env.VERCEL && err.code === "MODEL_NOT_FOUND") {
    const { buildModel } = require("./trainModel");
    const { finalModel } = buildModel();
    classifier = new SpamClassifier(finalModel);
  } else {
    console.error(`\n[Startup Error] ${err.message}\n`);
    process.exit(1);
  }
}

const app = express();
app.disable("x-powered-by");

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// Strict security headers; all scripts and styles load from local static assets.
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'self';"
  );
  next();
});

app.use(express.urlencoded({ extended: false, limit: "32kb" }));
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));

function validateEmailInput(rawEmail, rawSubject = "") {
  if (typeof rawEmail !== "string") {
    return { ok: false, error: "Please enter an email message to analyze." };
  }
  const email = rawEmail.trim();
  const subject = typeof rawSubject === "string" ? rawSubject.trim() : "";

  if (subject.length > MAX_SUBJECT_LENGTH) {
    return {
      ok: false,
      error: `Please keep the subject line under ${MAX_SUBJECT_LENGTH} characters.`
    };
  }
  if (!email) {
    return { ok: false, error: "Please enter an email message before analyzing." };
  }
  if (email.length < MIN_EMAIL_LENGTH) {
    return {
      ok: false,
      error: `Please enter at least ${MIN_EMAIL_LENGTH} characters so the classifier can analyze it.`
    };
  }
  if (email.length > MAX_EMAIL_LENGTH) {
    return {
      ok: false,
      error: `Please shorten the message to ${MAX_EMAIL_LENGTH.toLocaleString()} characters or fewer.`
    };
  }
  return { ok: true, email, subject };
}

function renderHome(res, state = {}, statusCode = 200) {
  return res.status(statusCode).render("index", {
    subject: state.subject || "",
    email: state.email || "",
    prediction: state.prediction || null,
    error: state.error || null,
    maxLength: MAX_EMAIL_LENGTH,
    minLength: MIN_EMAIL_LENGTH,
    maxSubjectLength: MAX_SUBJECT_LENGTH,
    modelMeta: classifier.meta
  });
}

app.get("/", (req, res) => {
  renderHome(res);
});

// Server-rendered fallback for browsers with JavaScript disabled.
app.post("/", (req, res) => {
  const validation = validateEmailInput(req.body.email, req.body.subject);
  if (!validation.ok) {
    return renderHome(
      res,
      {
        subject: typeof req.body.subject === "string" ? req.body.subject : "",
        email: typeof req.body.email === "string" ? req.body.email : "",
        error: validation.error
      },
      400
    );
  }

  const prediction = classifier.predict(validation.email, { subject: validation.subject });
  return renderHome(res, {
    subject: validation.subject,
    email: validation.email,
    prediction
  });
});

// JSON API endpoint used for progressive enhancement in public/js/app.js.
app.post("/api/check", (req, res) => {
  const validation = validateEmailInput(req.body?.email, req.body?.subject);
  if (!validation.ok) {
    return res.status(400).json({ error: validation.error });
  }

  const prediction = classifier.predict(validation.email, { subject: validation.subject });
  return res.json(prediction);
});

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    modelLoaded: Boolean(classifier),
    vocabularySize: classifier.meta.vocabularySize,
    metrics: classifier.meta.metrics
  });
});

app.use((req, res) => {
  renderHome(
    res,
    { error: "Page not found. Use the analyzer below to check an email message." },
    404
  );
});

app.use((err, req, res, _next) => {
  console.error(err);
  if (req.path.startsWith("/api/")) {
    return res.status(err.status === 413 ? 413 : 500).json({
      error:
        err.status === 413
          ? "Request body is too large."
          : "Something went wrong while analyzing the email."
    });
  }
  return renderHome(
    res,
    { error: "Something went wrong while analyzing the email. Please try again." },
    err.status === 413 ? 413 : 500
  );
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`SpamShield Email Spam Detector running at http://127.0.0.1:${PORT}`);
  });
}

module.exports = app;
