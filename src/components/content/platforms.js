export const PLATFORMS = [
  { value: "instagram_post", label: "Instagram Post", color: "#E1306C" },
  { value: "instagram_reel", label: "Instagram Reel", color: "#C13584" },
  { value: "facebook", label: "Facebook", color: "#1877F2" },
  { value: "twitter", label: "Twitter / X", color: "#1DA1F2" },
  { value: "linkedin", label: "LinkedIn", color: "#0A66C2" },
  { value: "tiktok", label: "TikTok", color: "#000000" },
  { value: "youtube", label: "YouTube", color: "#FF0000" },
  { value: "whatsapp_status", label: "WhatsApp Status", color: "#25D366" },
  { value: "pinterest", label: "Pinterest", color: "#E60023" },
  { value: "google_business_profile", label: "Google Business Profile", color: "#4285F4" },
  { value: "threads", label: "Threads", color: "#101010" },
];

export const PLATFORM_MAP = Object.fromEntries(PLATFORMS.map(p => [p.value, p]));

export const CONTENT_FORMATS = ["Single image", "Carousel", "Reel", "Story", "Short video", "Long-form video", "Text post", "Other"];
