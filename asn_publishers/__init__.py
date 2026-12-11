"""
ASN 2.0 - 可扩展社交平台发布器包
当前实现：哔哩哔哩图文动态 (bilibili_dynamic)，预留统一基类便于扩展小红书/专栏/微博等。
"""
from abc import ABC, abstractmethod
from typing import Any, Dict, List


class BasePublisher(ABC):
    platform_id: str = ""
    platform_name: str = ""

    @abstractmethod
    async def check_auth(self) -> Dict[str, Any]:
        ...

    @abstractmethod
    async def publish(self, content: str, image_urls: List[str], **kwargs) -> Dict[str, Any]:
        ...
