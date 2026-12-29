const express = require("express");
const app = express ();
const path = require("path");

const http = require("http");

const socketio = require("socket.io");
const server = http.createServer(app);
const io = socketio(server);
const port = Number(process.env.PORT || 3000);

app.set("view engine", "ejs");
app.use(express.static(path.join(__dirname, "public")));

const locations = new Map();

io.on("connection", function (socket){
    // show people who are already here to the newcomer
    for (const location of locations.values()) socket.emit("receive-location", location);

    socket.on("send-location", function (data) {
        const { latitude, longitude } = data || {};
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
        const location = { id: socket.id, latitude, longitude };
        locations.set(socket.id, location);
        io.emit("receive-location", location);
    });
    socket.on("disconnect", function () {
        locations.delete(socket.id);
        io.emit("user-disconnected", socket.id);
    });
    console.log("connected");
});

app.get("/", function (req, res) {
    res.render("index");
});

server.on("error", (error) => {
    console.error(`Could not start server on port ${port}: ${error.message}`);
    process.exitCode = 1;
});

server.listen(port, () => {
    console.log(`Server listening at http://localhost:${port}`);
});
