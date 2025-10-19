import express from "express";
import bodyParser from "body-parser";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import nodemailer from "nodemailer";
import { fileURLToPath } from "url";
import QRCode from "qrcode";

dotenv.config();
const app = express();
const PORT = process.env.PORT || 3000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Middleware
app.use(bodyParser.json({ limit: "10mb" }));
app.use(bodyParser.urlencoded({ extended: true, limit: "10mb" }));
app.use(express.static("public"));

// Helper functions
const ensureJSONFile = (file, defaultData = []) => {
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(defaultData, null, 2));
};

const readJSON = (file) => {
  ensureJSONFile(file);
  try {
    return JSON.parse(fs.readFileSync(file));
  } catch (err) {
    console.error("Error parsing JSON from file:", file, err);
    fs.writeFileSync(file, JSON.stringify([], null, 2));
    return [];
  }
};

const writeJSON = (file, data) =>
  fs.writeFileSync(file, JSON.stringify(data, null, 2));

// Ensure all JSON files exist
["users.json", "menu.json", "orders.json", "otps.json", "notifications.json"].forEach(f => ensureJSONFile(f));

// Admin credentials
const ADMIN = { email: "00adarsh.kudachi00@gmail.com", password: "123", name: "Admin" };

// SSE clients for live updates
let clients = [];
function broadcastOrders() {
  const orders = readJSON("orders.json");
  const menu = readJSON("menu.json");
  clients.forEach((c) =>
    c.write(`data: ${JSON.stringify({ orders, shopStatus, menu })}\n\n`)
  );
}

// Shop status
let shopStatus = { isOpen: false, acceptingOrders: true };

// Routes
app.get("/", (req, res) => res.redirect("/1.html"));
app.get("/dashboard.html", (req, res) =>
  res.sendFile(path.join(__dirname, "public", "dashboard.html"))
);
app.get("/home.html", (req, res) =>
  res.sendFile(path.join(__dirname, "public", "home.html"))
);

//
// 🔐 LOGIN
//
app.post("/login", (req, res) => {
  const { email, password, role } = req.body;

  if (role === "admin") {
    if (email === ADMIN.email && password === ADMIN.password)
      return res.json({
        msg: "Admin login success",
        role: "admin",
        name: ADMIN.name,
        redirect: "/dashboard.html",
      });
    return res.status(400).json({ msg: "Invalid admin credentials" });
  }

  const users = readJSON("users.json");
  const user = users.find(
    (u) => u.email === email && u.password === password && u.role === "student"
  );
  if (!user)
    return res.status(400).json({ msg: "Invalid student credentials" });

  res.json({
    msg: "Student login success",
    role: "student",
    redirect: "/home.html",
    email: user.email,
    name: user.name,
  });
});

//
// 🧾 SIGNUP
//
app.post("/signup", (req, res) => {
  const { email, password, name } = req.body;
  const users = readJSON("users.json");
  if (users.find((u) => u.email === email))
    return res.status(400).json({ msg: "Email already exists" });

  users.push({ email, password, name, role: "student" });
  writeJSON("users.json", users);
  res.json({ msg: "Signup success", email, name });
});

//
// 📧 SEND OTP
//
app.post("/send-otp", async (req, res) => {
  const { email } = req.body;
  const otp = Math.floor(100000 + Math.random() * 900000);

  let otps = readJSON("otps.json");
  otps = otps.filter((o) => o.email !== email);
  otps.push({ email, otp, createdAt: Date.now() });
  writeJSON("otps.json", otps);

  try {
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: { user: process.env.SMTP_EMAIL, pass: process.env.SMTP_PASS },
    });

    await transporter.sendMail({
      from: process.env.SMTP_EMAIL,
      to: email,
      subject: "Canteen System OTP",
      text: `Your OTP is: ${otp}`,
    });

    res.json({ msg: "OTP sent" });
  } catch (e) {
    console.log(e);
    res.status(500).json({ msg: "Error sending OTP" });
  }
});

//
// ✅ VERIFY OTP
//
app.post("/verify-otp", (req, res) => {
  const { email, otp } = req.body;
  let otps = readJSON("otps.json");
  const record = otps.find((o) => o.email === email && o.otp == otp);
  if (!record) return res.status(400).json({ msg: "Invalid OTP" });
  res.json({ msg: "OTP verified" });
});

//
// 🍔 MENU MANAGEMENT
//
app.get("/menu", (req, res) => res.json(readJSON("menu.json")));

app.post("/menu/add", (req, res) => {
  const { name, price, image, category } = req.body;
  if (!name || !price || !category)
    return res.status(400).json({ msg: "Enter name, price & category" });

  const menu = readJSON("menu.json");
  menu.push({
    id: Date.now(),
    name,
    price,
    image: image || "",
    category,
    available: true,
  });
  writeJSON("menu.json", menu);
  broadcastOrders();
  res.json({ msg: "Item added" });
});

app.post("/menu/update", (req, res) => {
  const { id, name, price, category } = req.body;
  if (!id || !name || !price || !category)
    return res.status(400).json({ msg: "Missing fields for update" });

  const menu = readJSON("menu.json");
  const item = menu.find((i) => i.id == id);
  if (!item) return res.status(404).json({ msg: "Menu item not found" });

  item.name = name;
  item.price = price;
  item.category = category;

  writeJSON("menu.json", menu);
  broadcastOrders();
  res.json(item);
});

// Toggle availability endpoint
app.post("/menu/update-availability", (req, res) => {
  const { id, available } = req.body;
  const menu = readJSON("menu.json");
  const item = menu.find((i) => i.id == id);
  if (!item) return res.status(404).json({ msg: "Menu item not found" });

  item.available = available;
  writeJSON("menu.json", menu);
  broadcastOrders();
  res.json({ msg: `Item ${available ? "available" : "not available"}` });
});

// Send SMS notification when item becomes available
app.post("/notify-sms", async (req, res) => {
  const { phone, itemName } = req.body;
  if (!phone || !itemName)
    return res.status(400).json({ msg: "Phone number or item name missing" });

  try {
    const params = new URLSearchParams();
    params.append("to", phone);
    params.append("text", `📢 Good news! ${itemName} is now available at Campus Canteen.`);

    const response = await fetch("https://sms77io.p.rapidapi.com/rcs/events", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "x-rapidapi-host": "sms77io.p.rapidapi.com",
        "x-rapidapi-key": process.env.RAPIDAPI_KEY,
      },
      body: params,
    });

    const data = await response.json();
    res.json({ success: true, data });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/menu/remove", (req, res) => {
  const { id } = req.body;
  let menu = readJSON("menu.json");
  menu = menu.filter((item) => item.id != id);
  writeJSON("menu.json", menu);
  broadcastOrders();
  res.json({ msg: "Item removed" });
});

//
// 🛒 STUDENT PLACE ORDER (Generate QR)
//
app.post("/order/initiate", async (req, res) => {
  const { email, items } = req.body;
  if (!email || !items?.length)
    return res.status(400).json({ msg: "Invalid order" });

  const totalAmount = items.reduce((sum, i) => sum + Number(i.price) * (i.qty || 1), 0);

  const newOrder = {
    id: Date.now(),
    studentName: email.split("@")[0],
    email,
    items,
    totalAmount,
    status: "Pending",
    createdAt: new Date().toISOString(),
  };

  const upiID = "7829606988-2@ybl";
  const upiURL = `upi://pay?pa=${upiID}&pn=kle cet Canteen&am=${totalAmount}&cu=INR&tn=Order%20${newOrder.id}`;

  try {
    const qrDataURL = await QRCode.toDataURL(upiURL);
    newOrder.qrCode = qrDataURL;
    newOrder.upiLink = upiURL;

    const orders = readJSON("orders.json");
    orders.push(newOrder);
    writeJSON("orders.json", orders);
    broadcastOrders();

    res.json({ orderId: newOrder.id, qrCode: qrDataURL, upiLink: upiURL });
  } catch (err) {
    console.error("QR Error:", err);
    res.status(500).json({ msg: "Failed to generate QR" });
  }
});

//
// ✅ CONFIRM PAYMENT
//
app.post("/order/confirm", (req, res) => {
  const { orderId, email } = req.body;
  let orders = readJSON("orders.json");
  const order = orders.find((o) => o.id == orderId && o.email === email);
  if (!order) return res.status(404).json({ msg: "Order not found" });

  order.status = "Paid";
  writeJSON("orders.json", orders);
  broadcastOrders();

  res.json({ msg: "Payment confirmed", redirect: "/home.html" });
});

//
// 🧑‍💼 STUDENT ORDERS
//
app.get("/student/orders", (req, res) => {
  const email = req.query.email;
  const orders = readJSON("orders.json").filter((o) => o.email === email);
  res.json(orders);
});

//
// 🧑‍💼 ADMIN ORDERS
//
app.get("/admin/orders", (req, res) => res.json(readJSON("orders.json")));
app.post("/admin/order/update", (req, res) => {
  const { orderId, status } = req.body;
  const orders = readJSON("orders.json");
  const order = orders.find((o) => o.id == orderId);
  if (!order) return res.status(404).json({ msg: "Order not found" });

  order.status = status;
  writeJSON("orders.json", orders);
  broadcastOrders();
  res.json({ msg: "Order updated" });
});

// LIVE ORDERS & HISTORY
app.get("/admin/orders/live", (req, res) => {
  const orders = readJSON("orders.json").filter(
    (o) => o.status !== "Paid" && o.status !== "Completed"
  );
  res.json(orders);
});

app.post("/admin/orders/live/complete", (req, res) => {
  const { orderId } = req.body;
  const orders = readJSON("orders.json");
  const order = orders.find((o) => o.id == orderId);
  if (!order) return res.status(404).json({ msg: "Order not found" });
  order.status = "Completed";
  writeJSON("orders.json", orders);
  broadcastOrders();
  res.json({ msg: "Order marked completed" });
});

app.get("/admin/orders/all", (req, res) => {
  const orders = readJSON("orders.json");
  res.json(orders);
});

//
// 👥 USERS
//
app.get("/users.json", (req, res) => res.json(readJSON("users.json")));

//
// 🔁 SSE STREAM FOR ADMIN DASHBOARD
//
app.get("/admin/orders/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  clients.push(res);
  req.on("close", () => {
    clients = clients.filter((c) => c !== res);
  });

  res.write(
    `data: ${JSON.stringify({ orders: readJSON("orders.json"), shopStatus, menu: readJSON("menu.json") })}\n\n`
  );
});

//
// 🏪 SHOP STATUS
//
app.post("/shop/open", (req, res) => {
  shopStatus = { isOpen: true, acceptingOrders: true };
  broadcastOrders();
  res.json({ msg: "Shop opened", shopStatus });
});

app.post("/shop/close", (req, res) => {
  shopStatus = { isOpen: false, acceptingOrders: false };
  broadcastOrders();
  res.json({ msg: "Shop closed", shopStatus });
});

app.post("/shop/pause", (req, res) => {
  if (shopStatus.isOpen) {
    shopStatus.acceptingOrders = false;
    broadcastOrders();
    res.json({ msg: "Orders paused", shopStatus });
  } else res.status(400).json({ msg: "Shop is closed" });
});

app.post("/shop/resume", (req, res) => {
  if (shopStatus.isOpen) {
    shopStatus.acceptingOrders = true;
    broadcastOrders();
    res.json({ msg: "Orders resumed", shopStatus });
  } else res.status(400).json({ msg: "Shop is closed" });
});

//
// 🚀 START SERVER
//
app.listen(PORT, () =>
  console.log(`✅ Server running at http://localhost:${PORT}`)
);
