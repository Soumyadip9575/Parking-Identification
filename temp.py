import subprocess
import time
import threading
from flask import Flask, jsonify, make_response

# ------------- GLOBAL STATE -------------
sensor_value = 0          # 0 = FAR, 1 = NEAR
last_event_time = time.time()
lock = threading.Lock()

# ------------- FLASK APP -------------
app = Flask(__name__)

@app.route("/sensor")
def get_sensor():
    """Return latest sensor value as JSON for the browser."""
    with lock:
        value = sensor_value

    resp = make_response(jsonify({"value": value}))
    # Allow calls from your admin.html (CORS)
    resp.headers["Access-Control-Allow-Origin"] = "*"
    return resp

# ------------- SENSOR THREADS -------------
def monitor_far_state():
    """If sensor is silent for 0.5s, treat as FAR (0)."""
    global last_event_time, sensor_value
    while True:
        now = time.time()
        with lock:
            if now - last_event_time > 0.5:
                sensor_value = 0
                last_event_time = now
        time.sleep(0.1)

def adb_listener():
    """Read ADB logcat and set sensor_value to 1 when NEAR."""
    global last_event_time, sensor_value
    print("Listening for Elliptic Proximity sensor events...\n")

    process = subprocess.Popen(
        ["adb", "logcat"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )

    try:
        for line in process.stdout:
            line = line.strip()
            # Same detection logic as your temp.py
            if "Elliptic" in line or "Proximity" in line or "near" in line.lower():
                with lock:
                    sensor_value = 1
                    last_event_time = time.time()
    except KeyboardInterrupt:
        print("\nStopped.")
        process.kill()

# ------------- MAIN -------------
if __name__ == "__main__":
    # Background threads
    threading.Thread(target=monitor_far_state, daemon=True).start()
    threading.Thread(target=adb_listener, daemon=True).start()

    # Run local API on http://127.0.0.1:5000/sensor
    print("Starting Flask API at http://127.0.0.1:5000/sensor")
    app.run(host="0.0.0.0", port=5000, debug=False)
