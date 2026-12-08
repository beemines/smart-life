package com.bee.smartlife.service.impl;

import cn.hutool.core.bean.BeanUtil;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.bee.smartlife.dto.Result;
import com.bee.smartlife.dto.UserDTO;
import com.bee.smartlife.entity.Follow;
import com.bee.smartlife.mapper.FollowMapper;
import com.bee.smartlife.service.IFollowService;
import com.baomidou.mybatisplus.spring.service.impl.ServiceImpl;
import com.bee.smartlife.service.IUserService;
import com.bee.smartlife.utils.UserHolder;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import jakarta.annotation.Resource;
import java.sql.Timestamp;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import static com.bee.smartlife.utils.RedisConstants.FEED_KEY;

/**
 * <p>
 *  服务实现类
 * </p>
 *
 * @author beemines
 * @since 2021-12-22
 */
@Service
public class FollowServiceImpl extends ServiceImpl<FollowMapper, Follow> implements IFollowService {

    @Resource
    private StringRedisTemplate stringRedisTemplate;
    @Resource
    private IUserService userService;
    @Resource
    private JdbcTemplate jdbc;

    @Override
    public Result follow(Long followUserId, Boolean isFollow) {
        // 1.获取登录用户
        Long userId = UserHolder.getUser().getId();
        String key = "follows:" + userId;
        String feedKey = FEED_KEY + userId;
        // 2.判断到底是关注还是取关
        if (Boolean.TRUE.equals(isFollow)) {
            // 防重复写入 tb_follow
            Long exists = query().eq("user_id", userId).eq("follow_user_id", followUserId).count();
            boolean isSuccess = exists != null && exists > 0;
            if (!isSuccess) {
                Follow follow = new Follow();
                follow.setUserId(userId);
                follow.setFollowUserId(followUserId);
                isSuccess = save(follow);
            }
            if (isSuccess) {
                // 把关注用户的id 放入redis的set集合 sadd follows:userId followUserId
                stringRedisTemplate.opsForSet().add(key, followUserId.toString());
                // 将被关注博主近期笔记回填到当前用户的关注 Feed 流，立即可见
                List<Map<String, Object>> recentBlogs = jdbc.queryForList(
                        "SELECT id, create_time FROM tb_blog WHERE user_id = ? ORDER BY id DESC LIMIT 10",
                        followUserId);
                for (Map<String, Object> row : recentBlogs) {
                    Object idObj = row.get("id");
                    if (idObj == null) continue;
                    long score = System.currentTimeMillis();
                    Object ts = row.get("create_time");
                    if (ts instanceof Timestamp t) {
                        score = t.getTime();
                    }
                    stringRedisTemplate.opsForZSet().add(feedKey, idObj.toString(), score);
                }
            }
        } else {
            // 3.取关，删除 delete from tb_follow where user_id = ? and follow_user_id = ?
            boolean isSuccess = remove(new QueryWrapper<Follow>()
                    .eq("user_id", userId).eq("follow_user_id", followUserId));
            if (isSuccess) {
                // 把关注用户的id从Redis集合中移除
                stringRedisTemplate.opsForSet().remove(key, followUserId.toString());
                // 同步清理关注 Feed 流中该博主的笔记
                List<Long> blogIds = jdbc.queryForList(
                        "SELECT id FROM tb_blog WHERE user_id = ?", Long.class, followUserId);
                if (!blogIds.isEmpty()) {
                    Object[] members = blogIds.stream().map(String::valueOf).toArray();
                    stringRedisTemplate.opsForZSet().remove(feedKey, members);
                }
            }
        }
        return Result.ok();
    }

    @Override
    public Result isFollow(Long followUserId) {
        // 1.获取登录用户
        Long userId = UserHolder.getUser().getId();
        // 2.查询是否关注 select count(*) from tb_follow where user_id = ? and follow_user_id = ?
        Long count = query().eq("user_id", userId).eq("follow_user_id", followUserId).count();
        // 3.判断
        return Result.ok(count>0);
    }

    @Override
    public Result followCommons(Long id) {
        // 1.获取当前用户
        Long userId = UserHolder.getUser().getId();
        String key = "follows:" + userId;
        String key2 = "follows:" + id;
        // 若 Redis 关注集合缺失或为空，从权威表 tb_follow 自动回源重建
        ensureFollowsCache(userId, key);
        ensureFollowsCache(id, key2);
        // 2.求交集
        Set<String> intersect = stringRedisTemplate.opsForSet().intersect(key, key2);
        if(intersect == null || intersect.isEmpty()){
            // 无交集
            return Result.ok(Collections.emptyList());
        }
        // 3.解析id集合
        List<Long> ids = intersect.stream().map(Long::valueOf).collect(Collectors.toList());
        // 4.查询用户
        List<UserDTO> users = userService.listByIds(ids)
                .stream()
                .map(user -> BeanUtil.copyProperties(user, UserDTO.class))
                .collect(Collectors.toList());
        return Result.ok(users);
    }

    private void ensureFollowsCache(Long userId, String key) {
        Long size = stringRedisTemplate.opsForSet().size(key);
        if (size != null && size > 0) {
            return;
        }
        List<Long> followIds = jdbc.queryForList(
                "SELECT follow_user_id FROM tb_follow WHERE user_id = ?", Long.class, userId);
        if (!followIds.isEmpty()) {
            String[] members = followIds.stream().map(String::valueOf).toArray(String[]::new);
            stringRedisTemplate.opsForSet().add(key, members);
        }
    }
}
