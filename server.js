const express = require("express");
const app = express();

// Inicia el bot de WhatsApp
require("./index.js");

const PORT = process.env.PORT || 3000;

app.get("/", (req, res) => res.send("✅ Bot Free Fire activo"));

app.listen(PORT, () => console.log(`🌐 Web viva en :${PORT}`));
