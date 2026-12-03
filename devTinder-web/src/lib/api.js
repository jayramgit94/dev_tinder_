import axios from "axios";
import { BASE_URL } from "../../utils/constants";

const api = axios.create({
  baseURL: BASE_URL,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const raw = error?.response?.data;
    let message =
      raw?.message ||
      raw?.error ||
      (typeof raw === "string" ? raw : "") ||
      error?.message ||
      "Something went wrong";

    if (typeof message === "string") {
      if (/^\s*</.test(message)) {
        message = `Unexpected response from API (${error?.response?.status || "error"}). Verify the backend URL/port.`;
      } else if (message === "Network Error") {
        message = "Cannot connect to API server. Check that the backend is running.";
      }
    } else {
      message = JSON.stringify(message);
    }

    return Promise.reject({
      ...error,
      message,
    });
  },
);

export default api;
