const socket = io();
const map = L.map("map").setView([0, 0], 2);

L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: "&copy; OpenStreetMap contributors"
}).addTo(map);

const markers = {};
let centeredOnLocation = false;
let currentLocation = null;
let destinationMarker = null;
let routeLayers = [];
let selectedRouteIndex = 0;
let ownLocationMarker = null;
let ownAccuracyCircle = null;
let lastRoutedFrom = null;
let activeDestination = null;
let journeyStarted = false;
let currentRoutes = [];
let routeRequestId = 0;
let searchRequestId = 0;

const routeStatus = document.getElementById("route-status");
const routeList = document.getElementById("route-list");
const clearRouteButton = document.getElementById("clear-route");
const destinationInput = document.getElementById("destination-input");
const searchResults = document.getElementById("search-results");
const journeyBox = document.getElementById("journey-box");
const journeyDistance = document.getElementById("journey-distance");
const journeyNext = document.getElementById("journey-next");
const startJourneyButton = document.getElementById("start-journey");
const currentLocationButton = document.getElementById("current-location-button");
const routeColors = ["#2474d2", "#d32f2f", "#2e7d32", "#7b1fa2"];
const destinationIcon = L.divIcon({
  className: "map-pin map-pin-red",
  html: '<span class="map-pin-inner"></span>',
  iconSize: [30, 42],
  iconAnchor: [15, 42],
  popupAnchor: [0, -38],
});

const liveLocationIcon = L.divIcon({
  className: "map-pin map-pin-blue",
  html: '<span class="map-pin-inner"></span>',
  iconSize: [30, 42],
  iconAnchor: [15, 42],
  popupAnchor: [0, -38],
});

function formatDistance(meters) {
  return meters >= 1000
    ? `${(meters / 1000).toFixed(1)} km`
    : `${Math.round(meters)} m`;
}

function formatDuration(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours} hr ${remainingMinutes} min`;
}

function routeTurnCount(route) {
  return route.legs?.reduce(
    (total, leg) => total + (leg.steps?.length || 0),
    0
  ) || 0;
}

function classifyRoutes(routes) {
  const fastestIndex = routes.reduce(
    (best, route, index) =>
      route.duration < routes[best].duration ? index : best,
    0
  );

  const safestIndex = routes.reduce(
    (best, route, index) =>
      routeTurnCount(route) < routeTurnCount(routes[best]) ? index : best,
    0
  );

  const minDuration = Math.min(...routes.map((route) => route.duration));
  const maxDuration = Math.max(...routes.map((route) => route.duration));
  const minDistance = Math.min(...routes.map((route) => route.distance));
  const maxDistance = Math.max(...routes.map((route) => route.distance));

  const normalizedDuration = (route) =>
    maxDuration === minDuration
      ? 0
      : (route.duration - minDuration) / (maxDuration - minDuration);
  const normalizedDistance = (route) =>
    maxDistance === minDistance
      ? 0
      : (route.distance - minDistance) / (maxDistance - minDistance);

  const balancedIndex = routes.reduce((best, route, index) => {
    const score = normalizedDuration(route) * 0.6 + normalizedDistance(route) * 0.4;
    const bestScore =
      normalizedDuration(routes[best]) * 0.6 +
      normalizedDistance(routes[best]) * 0.4;
    return score < bestScore ? index : best;
  }, 0);

  return routes.map((route, index) => {
    const parameters = [];
    if (index === fastestIndex) parameters.push("Fastest");
    if (index === safestIndex) parameters.push("Fewest steps");
    if (index === balancedIndex) parameters.push("Balanced");
    return {
      ...route,
      parameters,
      turnCount: routeTurnCount(route),
    };
  });
}

function clearRoutes() {
  routeLayers.forEach((layer) => map.removeLayer(layer));
  routeLayers = [];
  routeList.innerHTML = "";
  selectedRouteIndex = 0;
}

function showRoutes(routes, isRefresh) {
  const previousIndex = selectedRouteIndex;
  clearRoutes();
  if (isRefresh && previousIndex < routes.length) selectedRouteIndex = previousIndex;
  routes = classifyRoutes(routes);
  currentRoutes = routes;
  journeyBox.hidden = false;
  journeyBox.classList.toggle("active", journeyStarted);
  journeyDistance.textContent = formatDistance(routes[selectedRouteIndex].distance);
  journeyNext.textContent = "Follow the selected track, then start your journey.";

  routes.forEach((route, index) => {
    const isSelected = index === selectedRouteIndex;
    const coordinates = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
    const layer = L.polyline(coordinates, {
      color: routeColors[index % routeColors.length],
      weight: isSelected ? 7 : 4,
      opacity: isSelected ? 1 : 0.55,
    }).addTo(map);
    routeLayers.push(layer);

    const option = document.createElement("button");
    option.type = "button";
    option.className = `route-option${isSelected ? " active" : ""}`;
    const parameterBadges = route.parameters
      .map((parameter) => `<span class="route-badge">${parameter}</span>`)
      .join("");
    option.innerHTML = `
      <span class="route-color" style="background:${routeColors[index % routeColors.length]}"></span>
      <span>
        <strong>${route.parameters[0] ? route.parameters.join(" + ") : `Alternative ${index + 1}`}</strong>
        ${parameterBadges}
        ${formatDistance(route.distance)} - ${formatDuration(route.duration)}
        <small class="route-detail">${route.turnCount} step${route.turnCount === 1 ? "" : "s"}</small>
      </span>
    `;
    option.addEventListener("click", () => selectRoute(index));
    routeList.appendChild(option);
  });

  if (!isRefresh) {
    map.fitBounds(routeLayers[selectedRouteIndex].getBounds(), { padding: [50, 50] });
  }
}

function selectRoute(index) {
  selectedRouteIndex = index;
  routeLayers.forEach((layer, routeIndex) => {
    layer.setStyle({
      weight: routeIndex === index ? 7 : 4,
      opacity: routeIndex === index ? 1 : 0.55,
    });
  });

  Array.from(routeList.children).forEach((option, routeIndex) => {
    option.classList.toggle("active", routeIndex === index);
  });

  if (currentRoutes[index]) {
    journeyDistance.textContent = formatDistance(currentRoutes[index].distance);
  }
}

async function getRoutes(destination, isRefresh = false) {
  const requestId = ++routeRequestId;

  if (!currentLocation) {
    routeStatus.textContent = "Waiting for your current location...";
    return;
  }

  lastRoutedFrom = currentLocation;
  routeStatus.textContent = isRefresh ? "Updating live route..." : "Finding routes...";

  const url =
    `https://router.project-osrm.org/route/v1/driving/` +
    `${currentLocation.lng},${currentLocation.lat};${destination.lng},${destination.lat}` +
    `?alternatives=true&steps=true&geometries=geojson&overview=full`;

  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Routing request failed (${response.status})`);

    const data = await response.json();
    if (requestId !== routeRequestId) return;

    if (data.code !== "Ok" || !data.routes?.length) {
      throw new Error("No route was found.");
    }

    showRoutes(data.routes, isRefresh);
    routeStatus.textContent = `${data.routes.length} route${data.routes.length === 1 ? "" : "s"} found.`;
    updateJourneyProgress();
  } catch (error) {
    if (requestId !== routeRequestId) return;
    routeStatus.textContent = error.message;
  }
}

function resetJourney() {
  routeRequestId += 1;
  clearRoutes();
  currentRoutes = [];
  lastRoutedFrom = null;
  journeyStarted = false;
  journeyBox.hidden = true;
  journeyBox.classList.remove("active");
  journeyDistance.textContent = "--";
  journeyNext.textContent = "Select a route, then start your journey.";
  startJourneyButton.textContent = "Start journey";
  startJourneyButton.disabled = false;
}

function setDestination(destination, label) {
  resetJourney();
  if (destinationMarker) {
    map.removeLayer(destinationMarker);
  }

  destinationMarker = L.marker(destination, {
    icon: destinationIcon,
    title: "Destination",
  }).addTo(map);

  const popupContent = document.createElement("div");
  popupContent.textContent = label || "Destination";
  destinationMarker.bindPopup(popupContent);
  destinationMarker.bindTooltip("Destination", {
    permanent: true,
    direction: "top",
  });
  clearRouteButton.disabled = false;
  activeDestination = L.latLng(destination);
  map.setView(destination, Math.max(map.getZoom(), 15));
  getRoutes(destination);
  destinationInput.value = label || "";
  searchResults.innerHTML = "";
}

async function searchDestination(query) {
  const requestId = ++searchRequestId;
  const trimmedQuery = query.trim();
  if (trimmedQuery.length < 3) {
    searchResults.innerHTML = "";
    return;
  }

  routeStatus.textContent = "Searching destinations...";
  const params = new URLSearchParams({
    format: "json",
    q: trimmedQuery,
    limit: "5",
    addressdetails: "1",
  });

  try {
    const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: {
        Accept: "application/json",
      },
    });
    if (!response.ok) throw new Error(`Search failed (${response.status})`);

    const results = await response.json();
    if (requestId !== searchRequestId) return;

    searchResults.innerHTML = "";

    if (!results.length) {
      routeStatus.textContent = "No matching destination found.";
      return;
    }

    routeStatus.textContent = "Select a destination from the results.";
    results.forEach((result) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "search-result";
      button.setAttribute("role", "option");
      button.textContent = result.display_name;
      button.addEventListener("click", () => {
        setDestination(
          L.latLng(Number(result.lat), Number(result.lon)),
          result.display_name
        );
      });
      searchResults.appendChild(button);
    });
  } catch (error) {
    if (requestId !== searchRequestId) return;
    routeStatus.textContent = error.message;
  }
}

function nearestPointIndex(route, latlng) {
  let best = 0;
  let bestDistance = Infinity;
  route.geometry.coordinates.forEach(([lng, lat], index) => {
    const distance = latlng.distanceTo(L.latLng(lat, lng));
    if (distance < bestDistance) [best, bestDistance] = [index, distance];
  });
  return best;
}

// Measures to the nearest line segment, because points can be far apart on straight roads
function distanceFromRoute(route, latlng) {
  const points = route.geometry.coordinates.map(([lng, lat]) => map.project([lat, lng], 18));
  const here = map.project(latlng, 18);
  let closest = points[0];
  let pixels = Infinity;
  for (let i = 1; i < points.length; i += 1) {
    const candidate = L.LineUtil.closestPointOnSegment(here, points[i - 1], points[i]);
    if (here.distanceTo(candidate) < pixels) [closest, pixels] = [candidate, here.distanceTo(candidate)];
  }
  return latlng.distanceTo(map.unproject(closest, 18));
}

// OSRM sends no instruction text, so build it from type, modifier and road name
function getNextInstruction(route) {
  const steps = route.legs?.flatMap((leg) => leg.steps || []) || [];
  const here = nearestPointIndex(route, currentLocation);
  const step = steps.find((item) => {
    const [lng, lat] = item.maneuver.location;
    return nearestPointIndex(route, L.latLng(lat, lng)) > here;
  }) || steps[steps.length - 1];
  if (!step) return "Continue along the selected route.";

  const { type, modifier, location } = step.maneuver;
  const action = type === "arrive" ? "Arrive at your destination"
    : type === "roundabout" || type === "rotary" ? "Enter the roundabout"
    : modifier === "uturn" ? "Make a U-turn"
    : modifier === "straight" || !modifier ? "Continue straight"
    : `${type === "turn" || type === "end of road" ? "Turn" : "Keep"} ${modifier}`;
  const road = step.name && type !== "arrive" ? ` onto ${step.name}` : "";
  const away = formatDistance(currentLocation.distanceTo(L.latLng(location[1], location[0])));
  return `${action}${road} (${away})`;
}

function updateJourneyProgress() {
  if (!journeyStarted || !activeDestination || !currentLocation) return;

  const route = currentRoutes[selectedRouteIndex];
  if (route) {
    journeyNext.textContent = getNextInstruction(route);
  }

  const remaining = currentLocation.distanceTo(activeDestination);
  journeyDistance.textContent = formatDistance(remaining);

  if (remaining <= 50) {
    journeyStarted = false;
    activeDestination = null;
    journeyBox.classList.remove("active");
    startJourneyButton.textContent = "Journey complete";
    startJourneyButton.disabled = true;
    journeyNext.textContent = "You have reached your destination.";
  }
}

destinationInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") searchDestination(destinationInput.value);
  if (event.key === "Escape") searchResults.innerHTML = "";
});

startJourneyButton.addEventListener("click", () => {
  if (!currentRoutes.length) return;

  journeyStarted = true;
  journeyBox.classList.add("active");
  startJourneyButton.textContent = "Following route";
  startJourneyButton.disabled = true;
  routeStatus.textContent = "Journey started. Follow the selected route.";
  updateJourneyProgress();
});

currentLocationButton.addEventListener("click", () => {
  if (!currentLocation) {
    routeStatus.textContent = "Waiting for your current location...";
    navigator.geolocation?.getCurrentPosition(
      (position) => {
        const location = L.latLng(
          position.coords.latitude,
          position.coords.longitude
        );
        currentLocation = location;
        map.setView(location, 16);
      },
      () => {
        routeStatus.textContent = "Unable to get your current location.";
      },
      { enableHighAccuracy: true, timeout: 5000 }
    );
    return;
  }

  map.setView(currentLocation, 16);
  if (ownLocationMarker) {
    ownLocationMarker.openPopup();
  }
});

document.addEventListener("click", (event) => {
  if (!event.target.closest(".destination-search")) {
    searchResults.innerHTML = "";
  }
});

map.on("click", (event) => {
  setDestination(event.latlng, "Destination");
});

clearRouteButton.addEventListener("click", () => {
  searchRequestId += 1;
  resetJourney();
  activeDestination = null;
  if (destinationMarker) {
    map.removeLayer(destinationMarker);
    destinationMarker = null;
  }
  destinationInput.value = "";
  searchResults.innerHTML = "";
  clearRouteButton.disabled = true;
  routeStatus.textContent = "Click on the map to mark your destination.";
});

socket.on("user-disconnected", (id) => {
  if (markers[id]) map.removeLayer(markers[id]);
  delete markers[id];
});

socket.on("connect", () => {
  if (currentLocation) {
    socket.emit("send-location", { latitude: currentLocation.lat, longitude: currentLocation.lng });
  }
});

socket.on("receive-location", (data) => {
  const { id, latitude, longitude } = data;
  if (id === socket.id) return;
  if (markers[id]) {
    markers[id].setLatLng([latitude, longitude]);
  } else {
    markers[id] = L.marker([latitude, longitude]).addTo(map);
  }
});

if (navigator.geolocation) {
  navigator.geolocation.watchPosition(
    (position) => {
      const { latitude, longitude, accuracy, heading } = position.coords;
      const nextLocation = L.latLng(latitude, longitude);
      currentLocation = nextLocation;
      socket.emit("send-location", { latitude, longitude });

      if (ownLocationMarker) {
        ownLocationMarker.setLatLng(nextLocation);
      } else {
        ownLocationMarker = L.marker(nextLocation, {
          icon: liveLocationIcon,
          title: "Our location",
        }).addTo(map);
        ownLocationMarker.bindPopup("Your live location");
        ownLocationMarker.bindTooltip("Our location", {
          permanent: true,
          direction: "top",
        });
      }

      if (ownAccuracyCircle) {
        ownAccuracyCircle.setLatLng(nextLocation);
        ownAccuracyCircle.setRadius(accuracy);
      } else {
        ownAccuracyCircle = L.circle(nextLocation, {
          radius: accuracy,
          color: "#1976d2",
          weight: 1,
          fillColor: "#1976d2",
          fillOpacity: 0.12,
        }).addTo(map);
      }

      if (!centeredOnLocation) {
        map.setView(nextLocation, 16);
        centeredOnLocation = true;
      }

      updateJourneyProgress();

      if (activeDestination) {
        const moved = lastRoutedFrom ? lastRoutedFrom.distanceTo(nextLocation) : Infinity;
        const route = currentRoutes[selectedRouteIndex];
        // during a journey, reroute only after leaving the route
        const needsRoute = journeyStarted && route
          ? moved > 50 && distanceFromRoute(route, nextLocation) > 50
          : moved > 100;
        if (needsRoute) getRoutes(activeDestination, true);
      }

      if (Number.isFinite(heading)) {
        ownLocationMarker.setTooltipContent(`Heading: ${Math.round(heading)} deg`);
      }
    },
    (error) => {
      const messages = {
        1: "Location permission denied. Allow location access to track live.",
        2: "Your live location is currently unavailable.",
        3: "Live location request timed out.",
      };
      routeStatus.textContent = messages[error.code] || "Unable to get live location.";
      console.error("Unable to get your location:", error);
    },
    {
      enableHighAccuracy: true,
      timeout: 20000,
      maximumAge: 0,
    }
  );
} else {
  console.error("Geolocation is not supported by this browser.");
}