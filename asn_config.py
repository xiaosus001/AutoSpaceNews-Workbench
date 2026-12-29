"""
AutoSpaceNews (ASN) 2.5 - 配置文件
管理 API 密钥、OpenAI 兼容配置、Windows DPAPI 加密凭证（AI / B站 / Autorouter 中国航警）、
58+ 实测全绿数据源、谷价早晚双刷调度与极致省 Token 参数。
"""
import base64
import json
import logging
import os
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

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
_AUTOROUTER_CRED_FILE = os.path.join(BASE_DIR, ".asn_autorouter_cred")
_XOR_KEY = b"AutoSpaceNews2026"
_DPAPI_PREFIX = b"DPAPI1:"

_key_cache: Optional[str] = None
_bili_cache: Optional[Dict[str, Any]] = None
_ar_cache: Optional[Dict[str, Any]] = None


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
            ctypes.windll.kernel32.SetFileAttributesW(path, 0x80)
        except Exception:
            pass
    with open(path, "wb") as f:
        f.write(content)
    _set_windows_hidden(path)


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
    except Exception:
        pass


def get_autorouter_credentials() -> Dict[str, str]:
    global _ar_cache
    if _ar_cache is not None:
        return dict(_ar_cache)
    if os.path.exists(_AUTOROUTER_CRED_FILE):
        try:
            with open(_AUTOROUTER_CRED_FILE, "rb") as f:
                blob = f.read()
            raw, _ = _decrypt_secret(blob)
            data = json.loads(raw.decode("utf-8"))
            if isinstance(data, dict):
                _ar_cache = data
                return dict(data)
        except Exception:
            pass
    return {}


def save_autorouter_credentials(email: str, password: str) -> bool:
    global _ar_cache
    email = (email or "").strip()
    password = (password or "").strip()
    if not email or not password:
        _ar_cache = None
        if os.path.exists(_AUTOROUTER_CRED_FILE):
            try:
                os.remove(_AUTOROUTER_CRED_FILE)
            except Exception:
                pass
        return True
    try:
        cred = {"email": email, "password": password}
        encrypted = _encrypt_secret(json.dumps(cred).encode("utf-8"))
        _write_hidden_file(_AUTOROUTER_CRED_FILE, encrypted)
        _ar_cache = cred
        return True
    except Exception as e:
        logger.error(f"Failed to save autorouter cred: {e}")
        return False


_FEISHU_CRED_FILE = os.path.join(BASE_DIR, ".asn_feishu_cred")
_feishu_cache: Optional[Dict[str, Any]] = None


def get_feishu_credentials() -> Dict[str, Any]:
    global _feishu_cache
    if _feishu_cache is not None:
        return dict(_feishu_cache)
    if os.path.exists(_FEISHU_CRED_FILE):
        try:
            with open(_FEISHU_CRED_FILE, "rb") as f:
                blob = f.read()
            raw, needs_upgrade = _decrypt_secret(blob)
            data = json.loads(raw.decode("utf-8"))
            if isinstance(data, dict):
                _feishu_cache = data
                if needs_upgrade and os.name == "nt":
                    save_feishu_credentials(data)
                return dict(data)
        except Exception as e:
            logger.warning(f"Failed to read feishu cred file: {e}")
    return {}


def save_feishu_credentials(cred: Dict[str, Any]) -> bool:
    global _feishu_cache
    try:
        merged = get_feishu_credentials()
        for k, v in (cred or {}).items():
            if v is not None:
                merged[k] = v
        encrypted = _encrypt_secret(json.dumps(merged, ensure_ascii=False).encode("utf-8"))
        _write_hidden_file(_FEISHU_CRED_FILE, encrypted)
        _feishu_cache = merged
        return True
    except Exception as e:
        logger.error(f"Failed to save feishu cred: {e}")
        return False


def clear_feishu_credentials(keep_app: bool = True):
    global _feishu_cache
    if keep_app:
        cur = get_feishu_credentials()
        kept = {
            "app_id": cur.get("app_id", ""),
            "app_secret": cur.get("app_secret", ""),
            "table_url": cur.get("table_url", ""),
        }
        save_feishu_credentials(kept)
        # Remove auth tokens cleanly
        for k in ("user_access_token", "refresh_token", "token_expires_at", "user_open_id", "user_name", "avatar_url"):
            kept.pop(k, None)
        encrypted = _encrypt_secret(json.dumps(kept, ensure_ascii=False).encode("utf-8"))
        _write_hidden_file(_FEISHU_CRED_FILE, encrypted)
        _feishu_cache = kept
        return
    _feishu_cache = None
    if os.path.exists(_FEISHU_CRED_FILE):
        try:
            os.remove(_FEISHU_CRED_FILE)
        except Exception:
            pass


def is_deepseek_offpeak(now: Optional[datetime] = None) -> bool:
    """
    DeepSeek 官方错峰谷价半价时段（50% OFF）：
    UTC 16:30 ~ 00:30 = 北京时间 00:30 ~ 08:30
    """
    dt = now or datetime.now()
    mins = dt.hour * 60 + dt.minute
    return 30 <= mins <= 8 * 60 + 30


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
    default_cfg: Dict[str, Any] = {
        "provider": "deepseek",
        "base_url": _DEEPSEEK_BASE_URL,
        "model": _DEEPSEEK_MODEL,
        "concurrency": 4,
        "http_proxy": "",
        "fetch_images": True,
        "max_days_to_keep": MAX_DAYS_TO_KEEP,
        # 调度与省 Token 配置
        "schedule_mode": "daily_twice",  # daily_twice | interval
        "daily_times": ["07:30", "20:30"],  # 默认早 07:30(谷价半价) + 晚 20:30(晚报)
        "token_saver": True,              # 极致省 Token（紧凑数组 + 本地硬筛 + KV 缓存）
        "zh_direct_pass": True,           # 中文原生航天源本地规则直通（0 Token）
        "ai_budget_mode": "low_limit",    # low_limit（默认：后台 0 Token，仅手动触发 AI） | high_auto（全自动 AI 翻译/过滤）
        "daily_cost_limit_cny": 0.50,     # 高限度模式每日费用熔断上限（元，0 表示关闭）
        "rsshub_base": "https://rsshub.app",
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
    allowed = (
        "provider", "base_url", "model", "concurrency", "http_proxy",
        "fetch_images", "max_days_to_keep", "schedule_mode", "daily_times",
        "token_saver", "zh_direct_pass", "ai_budget_mode", "daily_cost_limit_cny", "rsshub_base",
    )
    for k in allowed:
        if k in cfg and cfg[k] is not None:
            current[k] = cfg[k]
    if current.get("ai_budget_mode") not in ("low_limit", "high_auto"):
        current["ai_budget_mode"] = "low_limit"
    try:
        current["daily_cost_limit_cny"] = max(0.0, min(100.0, round(float(current.get("daily_cost_limit_cny", 0.5)), 2)))
    except Exception:
        current["daily_cost_limit_cny"] = 0.5
    current["base_url"] = str(current.get("base_url") or _DEEPSEEK_BASE_URL).rstrip("/")
    current["rsshub_base"] = str(current.get("rsshub_base") or "https://rsshub.app").rstrip("/")
    current["concurrency"] = max(1, min(10, int(current.get("concurrency") or 4)))
    current["max_days_to_keep"] = max(1, min(90, int(current.get("max_days_to_keep") or MAX_DAYS_TO_KEEP)))
    if not isinstance(current.get("daily_times"), list) or not current["daily_times"]:
        current["daily_times"] = ["07:30", "20:30"]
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
# 默认频道配置
# ============================================================
DEFAULT_CHANNELS = [
    {
        "id": "space",
        "name": "航天核心",
        "description": "全球航天机构、发射任务、商业航天、中国航天与深空探测（55+ 实测源）",
        "ai_filter_mode": "space",
        "custom_prompt": "",
        "enabled": 1,
        "sort_order": 0,
    },
    {
        "id": "tech",
        "name": "科技与 AI",
        "description": "前沿科技、AI、开源与硬件动态（按需启用）",
        "ai_filter_mode": "general",
        "custom_prompt": "",
        "enabled": 0,
        "sort_order": 1,
    },
]

# 已知失效的旧源 ID（升级 DB 时自动清理）
DEPRECATED_SOURCE_IDS = [
    "rss_esa",
    "rss_everydayastronaut",
    "rss_spaceflight_insider",
    "rss_36kr",
    "rss_cnn_tech",
    "rss_fox_sci",
]

# ============================================================
# 58 个实测全绿高速数据源（航天全覆盖 + 中文航天 + 科技扩展）
# ============================================================
DEFAULT_SOURCES: List[Dict[str, Any]] = [
    # --- 官方航天机构（8 源） ---
    {"id": "rss_nasa", "channel_id": "space", "name": "NASA Breaking", "source_type": "rss", "url": "https://www.nasa.gov/news-release/feed/", "category": "官方机构", "lang": "en", "enabled": 1},
    {"id": "rss_nasa_jpl", "channel_id": "space", "name": "NASA JPL", "source_type": "rss", "url": "https://www.jpl.nasa.gov/feeds/news/", "category": "官方机构", "lang": "en", "enabled": 1},
    {"id": "rss_nasa_iss", "channel_id": "space", "name": "NASA Space Station", "source_type": "rss", "url": "https://www.nasa.gov/missions/station/feed/", "category": "官方机构", "lang": "en", "enabled": 1},
    {"id": "rss_nasa_artemis", "channel_id": "space", "name": "NASA Artemis", "source_type": "rss", "url": "https://www.nasa.gov/missions/artemis/feed/", "category": "官方机构", "lang": "en", "enabled": 1},
    {"id": "rss_nasa_tech", "channel_id": "space", "name": "NASA Tech", "source_type": "rss", "url": "https://www.nasa.gov/technology/feed/", "category": "官方机构", "lang": "en", "enabled": 1},
    {"id": "rss_nasa_webb", "channel_id": "space", "name": "NASA Webb", "source_type": "rss", "url": "https://www.nasa.gov/missions/webb/feed/", "category": "深空科学", "lang": "en", "enabled": 1},
    {"id": "rss_esa_top", "channel_id": "space", "name": "ESA Top News", "source_type": "rss", "url": "https://www.esa.int/rssfeed/TopNews", "category": "官方机构", "lang": "en", "enabled": 1},
    {"id": "rss_esa_sci", "channel_id": "space", "name": "ESA Space Science", "source_type": "rss", "url": "https://www.esa.int/rssfeed/Our_Activities/Space_Science", "category": "官方机构", "lang": "en", "enabled": 1},
    {"id": "rss_uksa", "channel_id": "space", "name": "UK Space Agency", "source_type": "rss", "url": "https://www.gov.uk/government/organisations/uk-space-agency.atom", "category": "官方机构", "lang": "en", "enabled": 1},

    # --- 核心航天 & 发射任务（10 源） ---
    {"id": "rss_spacenews", "channel_id": "space", "name": "SpaceNews", "source_type": "rss", "url": "https://spacenews.com/feed/", "category": "核心航天", "lang": "en", "enabled": 1},
    {"id": "rss_space_com", "channel_id": "space", "name": "Space.com", "source_type": "rss", "url": "https://www.space.com/feeds.xml", "category": "核心航天", "lang": "en", "enabled": 1},
    {"id": "rss_spaceflightnow", "channel_id": "space", "name": "Spaceflight Now", "source_type": "rss", "url": "https://spaceflightnow.com/feed/", "category": "发射任务", "lang": "en", "enabled": 1},
    {"id": "rss_nasaspaceflight", "channel_id": "space", "name": "NASASpaceFlight", "source_type": "rss", "url": "https://www.nasaspaceflight.com/feed/", "category": "发射任务", "lang": "en", "enabled": 1},
    {"id": "rss_spacedaily", "channel_id": "space", "name": "SpaceDaily", "source_type": "rss", "url": "https://www.spacedaily.com/spacedaily.xml", "category": "核心航天", "lang": "en", "enabled": 1},
    {"id": "rss_americaspace", "channel_id": "space", "name": "AmericaSpace", "source_type": "rss", "url": "https://www.americaspace.com/feed/", "category": "核心航天", "lang": "en", "enabled": 1},
    {"id": "rss_verge_space", "channel_id": "space", "name": "The Verge Space", "source_type": "rss", "url": "https://www.theverge.com/rss/space/index.xml", "category": "核心航天", "lang": "en", "enabled": 1},
    {"id": "rss_ars_space", "channel_id": "space", "name": "Ars Technica Space", "source_type": "rss", "url": "https://arstechnica.com/space/feed/", "category": "深度报道", "lang": "en", "enabled": 1},
    {"id": "rss_rocketstem", "channel_id": "space", "name": "RocketSTEM", "source_type": "rss", "url": "https://www.rocketstem.org/feed/", "category": "核心航天", "lang": "en", "enabled": 1},

    # --- 商业航天 & 卫星通信（10 源） ---
    {"id": "rss_payloadspace", "channel_id": "space", "name": "Payload Space", "source_type": "rss", "url": "https://payloadspace.com/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_europeanspaceflight", "channel_id": "space", "name": "European Spaceflight", "source_type": "rss", "url": "https://europeanspaceflight.com/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_teslarati_spacex", "channel_id": "space", "name": "Teslarati SpaceX", "source_type": "rss", "url": "https://www.teslarati.com/category/spacex/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_spaceexplored", "channel_id": "space", "name": "Space Explored", "source_type": "rss", "url": "https://spaceexplored.com/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_spacewatch", "channel_id": "space", "name": "SpaceWatch.Global", "source_type": "rss", "url": "https://spacewatch.global/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_spaceq", "channel_id": "space", "name": "SpaceQ", "source_type": "rss", "url": "https://spaceq.ca/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_techcrunch_space", "channel_id": "space", "name": "TechCrunch Space", "source_type": "rss", "url": "https://techcrunch.com/category/space/feed/", "category": "商业航天", "lang": "en", "enabled": 1},
    {"id": "rss_viasatellite", "channel_id": "space", "name": "Via Satellite", "source_type": "rss", "url": "https://www.satellitetoday.com/feed/", "category": "卫星通信", "lang": "en", "enabled": 1},
    {"id": "rss_satnews_daily", "channel_id": "space", "name": "SatNews Daily", "source_type": "rss", "url": "https://news.satnews.com/feed/", "category": "卫星通信", "lang": "en", "enabled": 1},
    {"id": "rss_gnews_spacex", "channel_id": "space", "name": "Google News SpaceX/Starship", "source_type": "rss", "url": "https://news.google.com/rss/search?q=SpaceX+OR+Starship+OR+Starlink+OR+Rocket+Lab&hl=en-US&gl=US&ceid=US:en", "category": "商业航天", "lang": "en", "enabled": 1},

    # --- 中文航天与商业航天专题（4 源） ---
    {"id": "rss_gnews_cn_space", "channel_id": "space", "name": "中国航天实时专题", "source_type": "rss", "url": "https://news.google.com/rss/search?q=%E4%B8%AD%E5%9B%BD%E8%88%AA%E5%A4%A9+OR+%E9%95%BF%E5%BE%81%E7%81%AB%E7%AE%AD+OR+%E5%A4%A9%E5%AE%AB%E7%A9%BA%E9%97%B4%E7%AB%99&hl=zh-CN&gl=CN&ceid=CN:zh-Hans", "category": "中文航天", "lang": "zh", "enabled": 1},
    {"id": "rss_gnews_cn_comm", "channel_id": "space", "name": "中国商业航天专题", "source_type": "rss", "url": "https://news.google.com/rss/search?q=%E5%95%86%E4%B8%9A%E8%88%AA%E5%A4%A9+OR+%E8%93%9D%E7%AE%AD%E8%88%AA%E5%A4%A9+OR+%E5%8F%AF%E5%9B%9E%E6%94%B6%E7%81%AB%E7%AE%AD+OR+%E5%8D%83%E5%B8%86%E6%98%9F%E5%BA%A7&hl=zh-CN&gl=CN&ceid=CN:zh-Hans", "category": "中文航天", "lang": "zh", "enabled": 1},
    {"id": "rss_gnews_cn_launch", "channel_id": "space", "name": "中国发射场动态专题", "source_type": "rss", "url": "https://news.google.com/rss/search?q=%E7%81%AB%E7%AE%AD%E5%8F%91%E5%B0%84+OR+%E6%96%87%E6%98%8C%E5%8F%91%E5%B0%84+OR+%E9%85%92%E6%B3%89%E5%8F%91%E5%B0%84&hl=zh-CN&gl=CN&ceid=CN:zh-Hans", "category": "中文航天", "lang": "zh", "enabled": 1},
    {"id": "api_sina_space", "channel_id": "space", "name": "新浪科技航天", "source_type": "sina", "url": "https://feed.mix.sina.com.cn/api/roll/get", "category": "中文航天", "lang": "zh", "enabled": 1},

    # --- 政策、轨道态势与国防太空（8 源） ---
    {"id": "rss_gnews_fcc_faa", "channel_id": "space", "name": "Google News FCC/FAA 太空监管", "source_type": "rss", "url": "https://news.google.com/rss/search?q=(FCC+OR+FAA)+(SpaceX+OR+Starlink+OR+Starship+OR+satellite+OR+lunar+OR+Lunarlink)+when:14d&hl=en-US&gl=US&ceid=US:en", "category": "政策追踪", "lang": "en", "enabled": 1},
    {"id": "rss_gnews_lunar_deep", "channel_id": "space", "name": "Google News 探月与深空专题", "source_type": "rss", "url": "https://news.google.com/rss/search?q=(Artemis+OR+lunar+OR+Lunarlink+OR+Moon)+(NASA+OR+SpaceX+OR+ESA)+when:14d&hl=en-US&gl=US&ceid=US:en", "category": "深空科学", "lang": "en", "enabled": 1},
    {"id": "rss_gnews_cn_global_space", "channel_id": "space", "name": "中文全球航天/SpaceX专题", "source_type": "rss", "url": "https://news.google.com/rss/search?q=(SpaceX+OR+%E6%98%9F%E8%88%B0+OR+%E6%98%9F%E9%93%BE+OR+%E6%9C%88%E9%93%BE+OR+Lunarlink+OR+FCC%E8%88%AA%E5%A4%A9)+when:14d&hl=zh-CN&gl=CN&ceid=CN:zh-Hans", "category": "中文航天", "lang": "zh", "enabled": 1},
    {"id": "rss_spacepolicy", "channel_id": "space", "name": "Space Policy Online", "source_type": "rss", "url": "https://spacepolicyonline.com/feed/", "category": "政策追踪", "lang": "en", "enabled": 1},
    {"id": "rss_keeptrack", "channel_id": "space", "name": "KeepTrack.Space", "source_type": "rss", "url": "https://keeptrack.space/rss.xml", "category": "轨道态势", "lang": "en", "enabled": 1},
    {"id": "rss_defensescoop", "channel_id": "space", "name": "DefenseScoop", "source_type": "rss", "url": "https://defensescoop.com/feed/", "category": "国防太空", "lang": "en", "enabled": 1},
    {"id": "rss_airandspaceforces", "channel_id": "space", "name": "Air & Space Forces", "source_type": "rss", "url": "https://www.airandspaceforces.com/feed/", "category": "国防太空", "lang": "en", "enabled": 1},
    {"id": "rss_breakingdefense", "channel_id": "space", "name": "Breaking Defense Space", "source_type": "rss", "url": "https://breakingdefense.com/category/space/feed/", "category": "国防太空", "lang": "en", "enabled": 1},

    # --- 深空科学、前沿技术与综合媒体（本地硬筛，几乎 0 Token 浪费） ---
    {"id": "rss_universetoday", "channel_id": "space", "name": "Universe Today", "source_type": "rss", "url": "https://www.universetoday.com/feed/", "category": "深空科学", "lang": "en", "enabled": 1},
    {"id": "rss_planetary", "channel_id": "space", "name": "The Planetary Society", "source_type": "rss", "url": "https://www.planetary.org/rss/articles", "category": "深空科学", "lang": "en", "enabled": 1},
    {"id": "rss_phys_space", "channel_id": "space", "name": "Phys.org Space", "source_type": "rss", "url": "https://phys.org/rss-feed/space-news/", "category": "深空科学", "lang": "en", "enabled": 1},
    {"id": "rss_sciencedaily_space", "channel_id": "space", "name": "ScienceDaily Space", "source_type": "rss", "url": "https://www.sciencedaily.com/rss/space_time/space_exploration.xml", "category": "深空科学", "lang": "en", "enabled": 1},
    {"id": "rss_astronomynow", "channel_id": "space", "name": "Astronomy Now", "source_type": "rss", "url": "https://astronomynow.com/feed/", "category": "深空科学", "lang": "en", "enabled": 1},
    {"id": "rss_newatlas_space", "channel_id": "space", "name": "New Atlas Space", "source_type": "rss", "url": "https://newatlas.com/space/index.rss", "category": "前沿技术", "lang": "en", "enabled": 1},
    {"id": "rss_ieee_aero", "channel_id": "space", "name": "IEEE Spectrum Aerospace", "source_type": "rss", "url": "https://spectrum.ieee.org/feeds/topic/aerospace.rss", "category": "前沿技术", "lang": "en", "enabled": 1},
    {"id": "rss_nextbigfuture", "channel_id": "space", "name": "NextBigFuture", "source_type": "rss", "url": "https://www.nextbigfuture.com/feed", "category": "综合媒体", "lang": "en", "enabled": 1},
    {"id": "rss_bbc_sci", "channel_id": "space", "name": "BBC Science", "source_type": "rss", "url": "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml", "category": "综合媒体", "lang": "en", "enabled": 1},
    {"id": "rss_guardian_space", "channel_id": "space", "name": "The Guardian Space", "source_type": "rss", "url": "https://www.theguardian.com/science/space/rss", "category": "综合媒体", "lang": "en", "enabled": 1},
    {"id": "rss_nyt_sci", "channel_id": "space", "name": "NYT Science", "source_type": "rss", "url": "https://rss.nytimes.com/services/xml/rss/nyt/Science.xml", "category": "综合媒体", "lang": "en", "enabled": 1},
    {"id": "rss_livescience", "channel_id": "space", "name": "LiveScience", "source_type": "rss", "url": "https://www.livescience.com/feeds/all", "category": "综合媒体", "lang": "en", "enabled": 1},
    {"id": "rss_cnbc_tech", "channel_id": "space", "name": "CNBC Tech & Space", "source_type": "rss", "url": "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=19854910", "category": "综合媒体", "lang": "en", "enabled": 1},
    {"id": "rss_science_org", "channel_id": "space", "name": "Science.org", "source_type": "rss", "url": "https://www.science.org/rss/news_current.xml", "category": "综合媒体", "lang": "en", "enabled": 1},

    # --- 权威聚合与发射日程 API（2 源） ---
    {"id": "api_snapi", "channel_id": "space", "name": "Spaceflight News API v4", "source_type": "snapi", "url": "https://api.spaceflightnewsapi.net/v4/", "category": "聚合 API", "lang": "en", "enabled": 1},
    {"id": "api_ll2", "channel_id": "space", "name": "Launch Library 2 发射日程", "source_type": "ll2", "url": "https://ll.thespacedevs.com/2.2.0/launch/upcoming/", "category": "发射日程", "lang": "en", "enabled": 1},

    # --- 可选「科技与 AI」扩展频道（5 源） ---
    {"id": "rss_ithome", "channel_id": "tech", "name": "IT之家", "source_type": "rss", "url": "https://www.ithome.com/rss/", "category": "中文科技", "lang": "zh", "enabled": 1},
    {"id": "rss_sspai", "channel_id": "tech", "name": "少数派", "source_type": "rss", "url": "https://sspai.com/feed", "category": "中文科技", "lang": "zh", "enabled": 1},
    {"id": "rss_solidot", "channel_id": "tech", "name": "Solidot", "source_type": "rss", "url": "https://www.solidot.org/index.rss", "category": "中文科技", "lang": "zh", "enabled": 1},
    {"id": "rss_hn", "channel_id": "tech", "name": "Hacker News", "source_type": "rss", "url": "https://hnrss.org/frontpage", "category": "海外科技", "lang": "en", "enabled": 1},
    {"id": "rss_mit_tr", "channel_id": "tech", "name": "MIT Tech Review", "source_type": "rss", "url": "https://www.technologyreview.com/feed/", "category": "海外科技", "lang": "en", "enabled": 1},
]

# RSSHub 一键挂载预设模板（在工作台源管理页点一下即可挂载）
RSSHUB_PRESETS = [
    {"name": "SpaceX 官方 X", "path": "/twitter/user/SpaceX", "category": "社交大V", "lang": "en"},
    {"name": "Elon Musk X", "path": "/twitter/user/elonmusk", "category": "社交大V", "lang": "en"},
    {"name": "NASASpaceFlight X", "path": "/twitter/user/NASASpaceflight", "category": "社交大V", "lang": "en"},
    {"name": "Rocket Lab X", "path": "/twitter/user/RocketLab", "category": "社交大V", "lang": "en"},
    {"name": "Blue Origin X", "path": "/twitter/user/blueorigin", "category": "社交大V", "lang": "en"},
    {"name": "中国航天科技集团 微博", "path": "/weibo/user/5386897742", "category": "中文社交", "lang": "zh"},
    {"name": "我们的太空 微博", "path": "/weibo/user/6528178851", "category": "中文社交", "lang": "zh"},
    {"name": "航天爱好者网 微博", "path": "/weibo/user/2275639515", "category": "中文社交", "lang": "zh"},
]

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

SUMMARY_MAX_LENGTH = 200
BATCH_SIZE = 25
CONTENT_PREVIEW = 150
EXISTING_STORIES_LIMIT = 20
