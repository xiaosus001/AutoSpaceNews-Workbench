"""
AutoSpaceNews (ASN) 2.0 - 配置文件
集中管理 API 密钥、OpenAI 兼容模型配置、B站加密凭证、默认频道与扩展数据源、存储路径和调度参数。
"""
import base64
import json
import logging
import os
from typing import Any, Dict, Optional, Tuple

logger = logging.getLogger(__name__)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
DB_PATH = os.path.join(DATA_DIR, "asn.db")
NEWS_FILE = os.path.join(DATA_DIR, "news.json")
MEDIA_CACHE_DIR = os.path.join(DATA_DIR, "media_cache")
UPLOAD_DIR = os.path.join(DATA_DIR, "uploads")
AI_CONFIG_FILE = os.path.join(DATA_DIR, "ai_config.json")

_DEEPSEEK_BASE_URL = "https://api.deepseek.com"
_DEEPSEEK_MODEL = "deepseek-v4-flash"

_KEY_FILE = os.path.join(BASE_DIR, ".asn_key")
_BILI_CRED_FILE = os.path.join(BASE_DIR, ".asn_bili_cred")
_XOR_KEY = b"AutoSpaceNews2026"

_key_cache: Optional[str] = None
_bili_cache: Optional[Dict[str, Any]] = None


def _xor_bytes(data: bytes, key: bytes) -> bytes:
    return bytes(b ^ key[i % len(key)] for i, b in enumerate(data))


def _set_windows_hidden(path: str):
    try:
        import ctypes
        ctypes.windll.kernel32.SetFileAttributesW(path, 0x02)
    except Exception:
        pass


def _write_hidden_file(path: str, content: bytes):
    if os.name == "nt" and os.path.exists(path):
        try:
            import ctypes
            ctypes.windll.kernel32.SetFileAttributesW(path, 0x80)  # FILE_ATTRIBUTE_NORMAL
        except Exception:
            pass
    with open(path, "wb") as f:
        f.write(content)
    _set_windows_hidden(path)


_DPAPI_PREFIX = b"DPAPI1:"


def _dpapi_protect(data: bytes) -> Optional[bytes]:
    if os.name != "nt":
        return None
    try:
        import ctypes
        from ctypes import wintypes

        class DATA_BLOB(ctypes.Structure):
            _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

        crypt32 = ctypes.windll.crypt32
        kernel32 = ctypes.windll.kernel32
        in_blob = DATA_BLOB(len(data), ctypes.create_string_buffer(data, len(data)))
        out_blob = DATA_BLOB()
        if not crypt32.CryptProtectData(ctypes.byref(in_blob), "ASN", None, None, None, 0, ctypes.byref(out_blob)):
            return None
        try:
            return ctypes.string_at(out_blob.pbData, out_blob.cbData)
        finally:
            kernel32.LocalFree(out_blob.pbData)
    except Exception:
        return None


def _dpapi_unprotect(data: bytes) -> Optional[bytes]:
    if os.name != "nt":
        return None
    try:
        import ctypes
        from ctypes import wintypes

        class DATA_BLOB(ctypes.Structure):
            _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

        crypt32 = ctypes.windll.crypt32
        kernel32 = ctypes.windll.kernel32
        in_blob = DATA_BLOB(len(data), ctypes.create_string_buffer(data, len(data)))
        out_blob = DATA_BLOB()
        if not crypt32.CryptUnprotectData(ctypes.byref(in_blob), None, None, None, None, 0, ctypes.byref(out_blob)):
            return None
        try:
            return ctypes.string_at(out_blob.pbData, out_blob.cbData)
        finally:
            kernel32.LocalFree(out_blob.pbData)
    except Exception:
        return None


def _encrypt_secret(raw: bytes) -> bytes:
    protected = _dpapi_protect(raw)
    if protected is not None:
        return _DPAPI_PREFIX + protected
    return _xor_bytes(base64.b64encode(raw), _XOR_KEY)


def _decrypt_secret(blob: bytes) -> Tuple[bytes, bool]:
    """返回 (明文字节, 是否为旧版 XOR 格式需自动升级)"""
    if blob.startswith(_DPAPI_PREFIX):
        plain = _dpapi_unprotect(blob[len(_DPAPI_PREFIX):])
        if plain is not None:
            return plain, False
        raise ValueError("DPAPI decrypt failed")
    decrypted = _xor_bytes(blob, _XOR_KEY)
    return base64.b64decode(decrypted), True


def get_api_key() -> str:
    global _key_cache
    env_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if env_key:
        _key_cache = env_key
        return env_key

    if _key_cache is not None:
        return _key_cache

    if os.path.exists(_KEY_FILE):
        try:
            with open(_KEY_FILE, "rb") as f:
                blob = f.read()
            raw, needs_upgrade = _decrypt_secret(blob)
            key = raw.decode("utf-8").strip()
            if key:
                _key_cache = key
                if needs_upgrade and os.name == "nt":
                    save_api_key(key)
                return key
        except Exception as e:
            logger.warning(f"Failed to read API key file: {e}")

    return ""


def save_api_key(key: str) -> bool:
    key = key.strip()
    if not key:
        return False
    try:
        encrypted = _encrypt_secret(key.encode("utf-8"))
        _write_hidden_file(_KEY_FILE, encrypted)
        global _key_cache
        _key_cache = key
        return True
    except Exception as e:
        logger.error(f"Failed to save API key: {e}")
        return False


def has_api_key() -> bool:
    return bool(get_api_key())


def clear_key_cache():
    global _key_cache
    _key_cache = None


def get_bili_credentials() -> Dict[str, Any]:
    global _bili_cache
    if _bili_cache is not None:
        return dict(_bili_cache)
    if os.path.exists(_BILI_CRED_FILE):
        try:
            with open(_BILI_CRED_FILE, "rb") as f:
                blob = f.read()
            raw, needs_upgrade = _decrypt_secret(blob)
            data = json.loads(raw.decode("utf-8"))
            if isinstance(data, dict):
                _bili_cache = data
                if needs_upgrade and os.name == "nt":
                    save_bili_credentials(data)
                return dict(data)
        except Exception as e:
            logger.warning(f"Failed to read Bilibili credentials: {e}")
    return {}


def save_bili_credentials(cred: Dict[str, Any]) -> bool:
    global _bili_cache
    try:
        raw = json.dumps(cred, ensure_ascii=False).encode("utf-8")
        encrypted = _encrypt_secret(raw)
        _write_hidden_file(_BILI_CRED_FILE, encrypted)
        _bili_cache = dict(cred)
        return True
    except Exception as e:
        logger.error(f"Failed to save Bilibili credentials: {e}")
        return False


def clear_bili_credentials():
    global _bili_cache
    _bili_cache = None
    try:
        if os.path.exists(_BILI_CRED_FILE):
            os.remove(_BILI_CRED_FILE)
    except Exception as e:
        logger.warning(f"Failed to remove Bilibili cred file: {e}")


class _APIKeyProxy:
    def __str__(self):
        return get_api_key()

    def __eq__(self, other):
        return get_api_key() == other

    def __bool__(self):
        return bool(get_api_key())

    def __len__(self):
        return len(get_api_key())

    def __repr__(self):
        return "****" if get_api_key() else ""

    def startswith(self, prefix):
        return get_api_key().startswith(prefix)


DEEPSEEK_API_KEY = _APIKeyProxy()
DEEPSEEK_BASE_URL = _DEEPSEEK_BASE_URL
DEEPSEEK_MODEL = _DEEPSEEK_MODEL


def get_ai_config() -> Dict[str, Any]:
    default_cfg = {
        "provider": "deepseek",
        "base_url": _DEEPSEEK_BASE_URL,
        "model": _DEEPSEEK_MODEL,
        "concurrency": 4,
        "http_proxy": "",
        "fetch_images": True,
        "max_days_to_keep": MAX_DAYS_TO_KEEP,
    }
    if os.path.exists(AI_CONFIG_FILE):
        try:
            with open(AI_CONFIG_FILE, "r", encoding="utf-8") as f:
                saved = json.load(f)
            if isinstance(saved, dict):
                default_cfg.update(saved)
        except Exception as e:
            logger.warning(f"Failed to read ai_config.json: {e}")
    return default_cfg


def save_ai_config(cfg: Dict[str, Any]) -> Dict[str, Any]:
    os.makedirs(DATA_DIR, exist_ok=True)
    current = get_ai_config()
    for k in ("provider", "base_url", "model", "concurrency", "http_proxy", "fetch_images", "max_days_to_keep"):
        if k in cfg and cfg[k] is not None:
            current[k] = cfg[k]
    current["base_url"] = str(current.get("base_url") or _DEEPSEEK_BASE_URL).rstrip("/")
    current["concurrency"] = max(1, min(10, int(current.get("concurrency") or 4)))
    current["max_days_to_keep"] = max(1, min(90, int(current.get("max_days_to_keep") or MAX_DAYS_TO_KEEP)))
    with open(AI_CONFIG_FILE, "w", encoding="utf-8") as f:
        json.dump(current, f, ensure_ascii=False, indent=2)
    return current


def get_httpx_kwargs(timeout: float = 30.0) -> Dict[str, Any]:
    cfg = get_ai_config()
    kwargs: Dict[str, Any] = {
        "timeout": timeout,
        "follow_redirects": True,
        "headers": {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/131.0.0.0 Safari/537.36"
            )
        },
    }
    proxy = (cfg.get("http_proxy") or "").strip()
    if proxy:
        kwargs["proxy"] = proxy
    return kwargs


# ============================================================
# 默认频道配置（支持航天核心 + 自定义扩展频道）
# ============================================================
DEFAULT_CHANNELS = [
    {
        "id": "space",
        "name": "航天核心",
        "description": "全球航天发射、商业航天、深空探测、卫星星座与太空政策",
        "ai_filter_mode": "space",
        "custom_prompt": "",
        "enabled": 1,
        "sort_order": 0,
    },
    {
        "id": "tech",
        "name": "科技与 AI",
        "description": "前沿科技、AI、开源与硬件动态（按需启用并可自由挂载 RSS 源）",
        "ai_filter_mode": "general",
        "custom_prompt": "",
        "enabled": 0,
        "sort_order": 1,
    },
]

# ============================================================
# 默认数据源列表（航天深化 + 发射日程 + 科技扩展）
# ============================================================
DEFAULT_SOURCES = [
    # --- 核心航天 RSS ---
    {"id": "rss_spacenews", "channel_id": "space", "name": "SpaceNews", "source_type": "rss", "url": "https://spacenews.com/feed/", "category": "核心航天", "lang": "en", "enabled": 1},
    {"id": "rss_nasa", "channel_id": "space", "name": "NASA Breaking", "source_type": "rss", "url": "https://www.nasa.gov/news-release/feed/", "category": "官方机构", "lang": "en", "enabled": 1},
    {"id": "rss_nasa_jpl", "channel_id": "space", "name": "NASA JPL", "source_type": "rss", "url": "https://www.jpl.nasa.gov/feeds/news/", "category": "官方机构", "lang": "en", "enabled": 1},
    {"id": "rss_esa", "channel_id": "space", "name": "ESA Space News", "source_type": "rss", "url": "https://www.esa.int/rssfeed/Our_Activities/Space_News", "category": "官方机构", "lang": "en", "enabled": 1},
    {"id": "rss_space_com", "channel_id": "space", "name": "Space.com", "source_type": "rss", "url": "https://www.space.com/feeds.xml", "category": "核心航天", "lang": "en", "enabled": 1},
    {"id": "rss_spaceflightnow", "channel_id": "space", "name": "Spaceflight Now", "source_type": "rss", "url": "https://spaceflightnow.com/feed/", "category": "发射任务", "lang": "en", "enabled": 1},
    {"id": "rss_nasaspaceflight", "channel_id": "space", "name": "NASASpaceFlight", "source_type": "rss", "url": "https://www.nasaspaceflight.com/feed/", "category": "发射任务", "lang": "en", "enabled": 1},
    {"id": "rss_payloadspace", "channel_id": "space", "name": "Payload Space", "source_type": "rss", "url": "https://payloadspace.com/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_europeanspaceflight", "channel_id": "space", "name": "European Spaceflight", "source_type": "rss", "url": "https://europeanspaceflight.com/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_everydayastronaut", "channel_id": "space", "name": "Everyday Astronaut", "source_type": "rss", "url": "https://everydayastronaut.com/feed/", "category": "发射任务", "lang": "en", "enabled": 1},
    {"id": "rss_teslarati_spacex", "channel_id": "space", "name": "Teslarati SpaceX", "source_type": "rss", "url": "https://www.teslarati.com/category/spacex/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_verge_space", "channel_id": "space", "name": "The Verge Space", "source_type": "rss", "url": "https://www.theverge.com/rss/space/index.xml", "category": "核心航天", "lang": "en", "enabled": 1},
    {"id": "rss_ars_space", "channel_id": "space", "name": "Ars Technica Space", "source_type": "rss", "url": "https://arstechnica.com/space/feed/", "category": "深度报道", "lang": "en", "enabled": 1},
    {"id": "rss_spaceflight_insider", "channel_id": "space", "name": "SpaceFlight Insider", "source_type": "rss", "url": "https://spaceflightinsider.com/feed/", "category": "核心航天", "lang": "en", "enabled": 1},
    {"id": "rss_spaceq", "channel_id": "space", "name": "SpaceQ", "source_type": "rss", "url": "https://spaceq.ca/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_universetoday", "channel_id": "space", "name": "Universe Today", "source_type": "rss", "url": "https://www.universetoday.com/feed/", "category": "深空科学", "lang": "en", "enabled": 1},
    {"id": "rss_planetary", "channel_id": "space", "name": "The Planetary Society", "source_type": "rss", "url": "https://www.planetary.org/rss/articles", "category": "深空科学", "lang": "en", "enabled": 1},
    {"id": "rss_spacepolicy", "channel_id": "space", "name": "Space Policy Online", "source_type": "rss", "url": "https://spacepolicyonline.com/feed/", "category": "政策追踪", "lang": "en", "enabled": 1},
    {"id": "rss_keeptrack", "channel_id": "space", "name": "KeepTrack.Space", "source_type": "rss", "url": "https://keeptrack.space/rss.xml", "category": "轨道态势", "lang": "en", "enabled": 1},
    {"id": "rss_defensescoop", "channel_id": "space", "name": "DefenseScoop", "source_type": "rss", "url": "https://defensescoop.com/feed/", "category": "国防太空", "lang": "en", "enabled": 1},
    {"id": "rss_airandspaceforces", "channel_id": "space", "name": "Air & Space Forces", "source_type": "rss", "url": "https://www.airandspaceforces.com/feed/", "category": "国防太空", "lang": "en", "enabled": 1},
    {"id": "rss_bbc_sci", "channel_id": "space", "name": "BBC Science", "source_type": "rss", "url": "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml", "category": "综合媒体", "lang": "en", "enabled": 1},
    {"id": "rss_guardian_space", "channel_id": "space", "name": "The Guardian Space", "source_type": "rss", "url": "https://www.theguardian.com/science/space/rss", "category": "综合媒体", "lang": "en", "enabled": 1},
    {"id": "rss_nyt_sci", "channel_id": "space", "name": "NYT Science", "source_type": "rss", "url": "https://rss.nytimes.com/services/xml/rss/nyt/Science.xml", "category": "综合媒体", "lang": "en", "enabled": 1},
    {"id": "rss_cnn_tech", "channel_id": "space", "name": "CNN Tech", "source_type": "rss", "url": "https://rss.cnn.com/rss/cnn_tech.rss", "category": "综合媒体", "lang": "en", "enabled": 0},
    {"id": "rss_fox_sci", "channel_id": "space", "name": "Fox News Science", "source_type": "rss", "url": "https://moxie.foxnews.com/google-publisher/science.xml", "category": "综合媒体", "lang": "en", "enabled": 0},
    # --- 内置聚合与发射 API ---
    {"id": "api_snapi", "channel_id": "space", "name": "Spaceflight News API v4", "source_type": "snapi", "url": "https://api.spaceflightnewsapi.net/v4/", "category": "聚合 API", "lang": "en", "enabled": 1},
    {"id": "api_ll2", "channel_id": "space", "name": "Launch Library 2 发射日程", "source_type": "ll2", "url": "https://ll.thespacedevs.com/2.2.0/launch/upcoming/", "category": "发射日程", "lang": "en", "enabled": 1},
    {"id": "api_sina_space", "channel_id": "space", "name": "新浪科技航天", "source_type": "sina", "url": "https://feed.mix.sina.com.cn/api/roll/get", "category": "中文资讯", "lang": "zh", "enabled": 1},
    # --- 可选科技与 AI 频道示例源 ---
    {"id": "rss_ithome", "channel_id": "tech", "name": "IT之家", "source_type": "rss", "url": "https://www.ithome.com/rss/", "category": "中文科技", "lang": "zh", "enabled": 1},
    {"id": "rss_36kr", "channel_id": "tech", "name": "36氪", "source_type": "rss", "url": "https://36kr.com/feed", "category": "中文科技", "lang": "zh", "enabled": 1},
    {"id": "rss_hn", "channel_id": "tech", "name": "Hacker News", "source_type": "rss", "url": "https://hnrss.org/frontpage", "category": "海外科技", "lang": "en", "enabled": 1},
]

# 兼容旧代码引用
RSS_FEEDS = [
    {"name": s["name"], "url": s["url"], "lang": s["lang"]}
    for s in DEFAULT_SOURCES
    if s["source_type"] == "rss" and s["channel_id"] == "space" and s["enabled"]
]
BIDDING_SOURCES = []

MAX_DAYS_TO_KEEP = 14
MAX_SOURCES_PER_STORY = 15
FETCH_INTERVAL_MINUTES = 240
HOST = os.environ.get("ASN_HOST", "127.0.0.1")
PORT = 8890

SUMMARY_MAX_LENGTH = 360
BATCH_SIZE = 15
CONTENT_PREVIEW = 300
EXISTING_STORIES_LIMIT = 25
